import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DynamicRbacEngineService } from '../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import type {
  ISearchRepository,
  SearchGroupRecord,
} from './data-access/interfaces/search.repository.interface';
import { SearchService, sanitizeSearchSnippet } from './services/search.service';

function makeDecision(
  allowed: boolean,
  effectiveScope: 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT' | null,
) {
  return {
    allowed,
    effectiveScope,
    roleVersion: 1,
    decisionCode: allowed
      ? ('ALLOWED' as const)
      : ('DENIED_NO_MATCHING_GRANT' as const),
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
    const dynamicRbac = {
      evaluatePermission,
    } as unknown as DynamicRbacEngineService;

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

  it('rejects query shorter than 2 characters after normalization or containing NUL bytes', async () => {
    const repo: ISearchRepository = { searchByTypes: vi.fn() };
    const dynamicRbac = {
      evaluatePermission: vi.fn(),
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    for (const badQuery of [
      ' \u200Ba\u200C ',
      'a\u0007',
      'ab\u0000cd',
      '\u0000\u0000',
    ]) {
      await expect(
        service.search({
          tenantId: 'tenant-1',
          actorUserId: 'user-1',
          actorEmployeeId: null,
          actorBranchId: null,
          actorDepartmentId: null,
          query: badQuery,
        }),
      ).rejects.toThrow(BadRequestException);
    }
    expect(repo.searchByTypes).not.toHaveBeenCalled();
  });

  it('rejects query longer than 120 characters after normalization or >256 raw chars', async () => {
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

    await expect(
      service.search({
        tenantId: 'tenant-1',
        actorUserId: 'user-1',
        actorEmployeeId: null,
        actorBranchId: null,
        actorDepartmentId: null,
        query: `${' '.repeat(260)}ab`,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('fails closed for BRANCH or GROUP scoped grants missing or blank bindings and skips repository call', async () => {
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
    const dynamicRbac = {
      evaluatePermission,
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    const result = await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-1',
      actorEmployeeId: null,
      actorBranchId: '   ',
      actorDepartmentId: null,
      query: 'Phnom Penh',
      types: ['branches', 'departments'],
    });

    expect(searchByTypes).not.toHaveBeenCalled();
    expect(result.groups).toEqual([]);
  });

  it('fails closed when RBAC engine returns an effectiveScope weaker than entity requestedScope or unknown', async () => {
    const searchByTypes = vi.fn();
    const repo: ISearchRepository = { searchByTypes };
    const evaluatePermission = vi.fn().mockImplementation(async (req) => {
      if (req.permissionTarget === 'core-hr:branches:read') {
        return makeDecision(true, 'SELF');
      }
      if (req.permissionTarget === 'config:snapshots:read') {
        return makeDecision(true, 'BRANCH');
      }
      return {
        ...makeDecision(true, 'TENANT'),
        effectiveScope: 'GLOBAL' as unknown as 'TENANT',
      };
    });
    const dynamicRbac = {
      evaluatePermission,
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    const result = await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
      query: 'Policy',
      types: ['branches', 'snapshots', 'jobs'],
    });

    expect(searchByTypes).not.toHaveBeenCalled();
    expect(result.groups).toEqual([]);
  });

  it('pre-filters Sensitive audit_logs during default omnibox fan-out to avoid WORM denial flooding while still auditing explicit probes', async () => {
    const searchByTypes = vi.fn().mockResolvedValue([]);
    const repo: ISearchRepository = { searchByTypes };
    const getEffectivePermissions = vi.fn().mockResolvedValue({
      roleKeys: ['EMPLOYEE'],
      // Even wildcard `*:*` MUST NOT satisfy ADM-15 Sensitive pre-filter
      permissions: ['core-hr:employees:read', '*:*'],
    });
    const evaluatePermission = vi.fn().mockImplementation(async (req) => {
      if (req.permissionTarget === 'core-hr:employees:read') {
        return makeDecision(true, 'SELF');
      }
      return makeDecision(false, null);
    });
    const dynamicRbac = {
      getEffectivePermissions,
      evaluatePermission,
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    // 1. Default Ctrl+K fan-out (types omitted): never calls evaluatePermission on audit:worm:read
    await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-emp',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
      query: 'Sophea',
    });

    expect(getEffectivePermissions).toHaveBeenCalledWith('tenant-1', 'user-emp');
    const defaultTargets = evaluatePermission.mock.calls.map(
      (call) => (call[0] as { permissionTarget: string }).permissionTarget,
    );
    expect(defaultTargets).not.toContain('audit:worm:read');
    expect(searchByTypes).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [
          expect.objectContaining({
            entityType: 'employees',
            scope: expect.objectContaining({ effectiveScope: 'SELF' }),
          }),
        ],
      }),
    );

    // 2. Explicit `types: ['audit_logs']` probe: MUST call evaluatePermission('audit:worm:read', Sensitive)
    evaluatePermission.mockClear();
    await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-emp',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
      query: 'PAYROLL',
      types: ['audit_logs'],
    });

    expect(evaluatePermission).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionTarget: 'audit:worm:read',
        requestedScope: 'TENANT',
        fieldSensitivity: 'Sensitive',
      }),
    );
  });

  it('still runs full evaluatePermission on audit_logs during default fan-out when actor holds explicit non-wildcard audit:worm:read', async () => {
    const searchByTypes = vi.fn().mockResolvedValue([]);
    const repo: ISearchRepository = { searchByTypes };
    const getEffectivePermissions = vi.fn().mockResolvedValue({
      roleKeys: ['HR_ADMIN'],
      permissions: ['audit:worm:read', 'core-hr:employees:read'],
    });
    const evaluatePermission = vi.fn().mockImplementation(async (req) => {
      if (req.permissionTarget === 'audit:worm:read') {
        return makeDecision(true, 'TENANT');
      }
      return makeDecision(false, null);
    });
    const dynamicRbac = {
      getEffectivePermissions,
      evaluatePermission,
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-hr',
      actorEmployeeId: 'emp-hr',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
      query: 'PAYROLL',
    });

    expect(evaluatePermission).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionTarget: 'audit:worm:read',
        requestedScope: 'TENANT',
        fieldSensitivity: 'Sensitive',
      }),
    );
    expect(searchByTypes).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [expect.objectContaining({ entityType: 'audit_logs' })],
      }),
    );
  });

  it('redacts embedded PII, credentials, and AES-GCM envelopes from audit_logs snippets and strips extra fields', async () => {
    const searchByTypes = vi.fn().mockResolvedValue([
      {
        entityType: 'audit_logs',
        totalEstimate: 1,
        items: [
          {
            id: 'aud-1',
            title: 'CANDIDATE_EXPORT',
            subtitle:
              'Exported alice.candidate@example.com phone +855 12 345 678 token Bearer eyJhbGciOi.secret.sig enc v2:AAAAAAAAAAAAAAAAAAAAAA==:BBBBBBBBBBBBBBBBBBBBBB==:CCCCCCCCCC== db postgres://admin:pw@db.internal:5432/nexhr',
            badge: 'STATUTORY',
            beforeAfterJson: { secret: 'MUST_NEVER_LEAK' },
          } as unknown as SearchGroupRecord['items'][number],
        ],
      },
      {
        entityType: 'employees',
        totalEstimate: 1,
        items: [
          {
            id: 'emp-1',
            title: 'Sophea Chan',
            subtitle: 'EMP-001 · ចាន់ សុភា',
            badge: 'ACTIVE',
            baseSalaryEnc: 'v2:salary',
            nationalIdEnc: 'v2:nid',
            bankAccountEnc: 'v2:bank',
          } as unknown as SearchGroupRecord['items'][number],
        ],
      },
    ]);
    const repo: ISearchRepository = { searchByTypes };
    const evaluatePermission = vi
      .fn()
      .mockResolvedValue(makeDecision(true, 'TENANT'));
    const dynamicRbac = {
      evaluatePermission,
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    const result = await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-owner',
      actorEmployeeId: 'emp-owner',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
      query: 'EXPORT',
      types: ['audit_logs', 'employees'],
    });

    const auditItem = result.groups[0].items[0];
    expect(auditItem.subtitle).toBeDefined();
    expect(auditItem.subtitle!.length).toBeLessThanOrEqual(160);
    expect(auditItem.subtitle).not.toContain('alice.candidate@example.com');
    expect(auditItem.subtitle).not.toContain('+855 12 345 678');
    expect(auditItem.subtitle).not.toContain('eyJhbGciOi');
    expect(auditItem.subtitle).not.toContain('v2:AAAA');
    expect(auditItem.subtitle).not.toContain('db.internal');
    expect('beforeAfterJson' in auditItem).toBe(false);

    const empItem = result.groups[1].items[0];
    expect(Object.keys(empItem).sort()).toEqual([
      'badge',
      'href',
      'id',
      'subtitle',
      'title',
    ]);
  });

  it('sanitizeSearchSnippet preserves normal audit messages & ISO dates while redacting PII/secrets', () => {
    expect(
      sanitizeSearchSnippet('Approved payroll cycle 2026-03-31 for HQ', {
        redactPii: true,
      }),
    ).toBe('Approved payroll cycle 2026-03-31 for HQ');
    expect(
      sanitizeSearchSnippet('Contact 012-345-678 or hr@nexhr.io', {
        redactPii: true,
      }),
    ).toBe('Contact [REDACTED_PHONE] or [REDACTED_EMAIL]');
  });

  it('clamps limitPerType to max 10 and passes Sensitive requirement for audit_logs', async () => {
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
