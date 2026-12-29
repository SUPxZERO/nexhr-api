import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { HEADERS_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
} from '../../../common/decorators';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import { StrictUuidPipe } from '../../../common/utils/uuid.util';
import type { AuthIamService } from '../services/auth-iam.service';
import type { DynamicRbacEngineService } from '../services/sub-modules/dynamic-rbac-engine.service';
import {
  ROLES_EXPORT_CONTENT_DISPOSITION,
  ROLES_EXPORT_CSV_HEADERS,
  summarizeAbacConditions,
} from './dto/rbac-export.dto';
import { RbacController } from './rbac.controller';

const SWAGGER_API_PRODUCES = 'swagger/apiProduces';
const SWAGGER_API_RESPONSE = 'swagger/apiResponse';

describe('RbacController (Wave 2 Hardening & Roles CSV Export)', () => {
  const tenantId = '00000000-0000-0000-0000-0000000000a1';
  const otherTenantId = '00000000-0000-0000-0000-0000000000a2';
  const roleId = '00000000-0000-0000-0000-0000000000r1'.replace('r', 'c');
  const leaseId = '00000000-0000-0000-0000-0000000000d1';
  const actor: AuthenticatedUser = {
    userId: '00000000-0000-0000-0000-0000000000b1',
    email: 'hr-admin@jl-enterprise.local',
    tenantId,
    roleKeys: ['HR_ADMIN'],
    tokenVersion: 1,
    sessionId: 'sid-1',
  };

  let authIamService: {
    listRoles: ReturnType<typeof vi.fn>;
    createRole: ReturnType<typeof vi.fn>;
    replaceRoleGrants: ReturnType<typeof vi.fn>;
    explainPermission: ReturnType<typeof vi.fn>;
    listBreakGlassLeases: ReturnType<typeof vi.fn>;
    requestBreakGlassLease: ReturnType<typeof vi.fn>;
    approveBreakGlassLease: ReturnType<typeof vi.fn>;
    revokeBreakGlassLease: ReturnType<typeof vi.fn>;
  };
  let dynamicRbac: {
    recordRoleCreatedAudit: ReturnType<typeof vi.fn>;
  };
  let controller: RbacController;

  beforeEach(() => {
    authIamService = {
      listRoles: vi.fn().mockResolvedValue([]),
      createRole: vi.fn().mockResolvedValue({
        roleId,
        tenantId,
        roleName: 'PAYROLL_VIEWER',
        permissionStrings: ['payroll:cycles:read'],
        roleVersion: 1,
        isSystemDefault: false,
        grants: [],
      }),
      replaceRoleGrants: vi.fn().mockResolvedValue([]),
      explainPermission: vi.fn().mockResolvedValue({
        allowed: false,
        effectiveScope: null,
        roleVersion: 1,
        decisionCode: 'DENIED_NO_MATCHING_GRANT',
        matchedAllowGrantIds: [],
        matchedDenyGrantIds: [],
        evaluatedRoles: [],
      }),
      listBreakGlassLeases: vi.fn().mockResolvedValue([]),
      requestBreakGlassLease: vi.fn(),
      approveBreakGlassLease: vi.fn(),
      revokeBreakGlassLease: vi.fn(),
    };
    dynamicRbac = {
      recordRoleCreatedAudit: vi.fn().mockResolvedValue(undefined),
    };
    controller = new RbacController(
      authIamService as unknown as AuthIamService,
      dynamicRbac as unknown as DynamicRbacEngineService,
    );
  });

  it('binds StrictUuidPipe to all :id route parameters and rejects malformed UUIDs with RFC 9457 400', async () => {
    for (const methodName of [
      'replaceRoleGrants',
      'approveBreakGlass',
      'revokeBreakGlass',
    ] as const) {
      const routeArgs = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        RbacController,
        methodName,
      ) as Record<string, { data?: string; pipes?: unknown[] }> | undefined;
      expect(routeArgs, `${methodName} missing route args metadata`).toBeDefined();
      const idParamMeta = Object.values(routeArgs!).find(
        (meta) => meta.data === 'id',
      );
      expect(idParamMeta, `${methodName} missing @Param('id')`).toBeDefined();
      const strictPipe = idParamMeta!.pipes?.find(
        (pipe) => pipe instanceof StrictUuidPipe,
      ) as StrictUuidPipe | undefined;
      expect(
        strictPipe,
        `${methodName} missing StrictUuidPipe on :id`,
      ).toBeInstanceOf(StrictUuidPipe);
      expect(() => strictPipe!.transform('not-a-uuid')).toThrow(
        BadRequestException,
      );
    }

    await expect(
      controller.replaceRoleGrants(tenantId, actor, 'not-a-uuid', {
        grants: [],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.approveBreakGlass(tenantId, actor, '../bad-lease'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.revokeBreakGlass(tenantId, actor, '12345', {}),
    ).rejects.toThrow(BadRequestException);

    expect(authIamService.replaceRoleGrants).not.toHaveBeenCalled();
    expect(authIamService.approveBreakGlassLease).not.toHaveBeenCalled();
    expect(authIamService.revokeBreakGlassLease).not.toHaveBeenCalled();
  });

  it('declares strict @RequirePermission tiers (Sensitive on privileged RBAC/Break-Glass writes) and Swagger metadata', () => {
    const expectedPolicies: Record<string, PermissionRequirement> = {
      listRoles: { target: 'rbac:roles:read', scope: 'TENANT' },
      exportRoles: { target: 'rbac:roles:read', scope: 'TENANT' },
      createRole: {
        target: 'rbac:roles:write',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
      replaceRoleGrants: {
        target: 'rbac:grants:write',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
      evaluate: { target: 'rbac:evaluate', scope: 'TENANT' },
      listBreakGlass: { target: 'rbac:break-glass:read', scope: 'TENANT' },
      requestBreakGlass: {
        target: 'rbac:break-glass:request',
        scope: 'TENANT',
      },
      approveBreakGlass: {
        target: 'rbac:break-glass:approve',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
      revokeBreakGlass: {
        target: 'rbac:break-glass:revoke',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
    };

    for (const [methodName, expected] of Object.entries(expectedPolicies)) {
      const handler = (
        RbacController.prototype as unknown as Record<string, unknown>
      )[methodName];
      const meta = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        handler as object,
      ) as PermissionRequirement | undefined;
      expect(meta, `${methodName} @RequirePermission mismatch`).toEqual(
        expected,
      );
    }

    // Verify GET /roles/export Swagger + CSV response headers
    const exportProduces = Reflect.getMetadata(
      SWAGGER_API_PRODUCES,
      RbacController.prototype.exportRoles,
    ) as string[] | undefined;
    expect(exportProduces).toEqual(['text/csv']);

    const exportResponses = Reflect.getMetadata(
      SWAGGER_API_RESPONSE,
      RbacController.prototype.exportRoles,
    ) as Record<string, { schema?: { type?: string } }> | undefined;
    expect(exportResponses?.['200']?.schema).toEqual({ type: 'string' });

    const exportHeaders = Reflect.getMetadata(
      HEADERS_METADATA,
      RbacController.prototype.exportRoles,
    ) as Array<{ name: string; value: string }> | undefined;
    expect(exportHeaders).toEqual(
      expect.arrayContaining([
        { name: 'Content-Type', value: 'text/csv; charset=utf-8' },
        {
          name: 'Content-Disposition',
          value: ROLES_EXPORT_CONTENT_DISPOSITION,
        },
        { name: 'Cache-Control', value: 'no-store' },
        { name: 'X-Content-Type-Options', value: 'nosniff' },
      ]),
    );
    expect(ROLES_EXPORT_CONTENT_DISPOSITION).toContain(
      'filename="nexhr-roles-grants.csv"',
    );

    // Verify approveBreakGlass documents 400 Bad Request for malformed UUIDs / TTL bounds
    const approveResponses = Reflect.getMetadata(
      SWAGGER_API_RESPONSE,
      RbacController.prototype.approveBreakGlass,
    ) as Record<string, unknown> | undefined;
    expect(approveResponses?.['400']).toBeDefined();
  });

  it('fails closed when actor context is missing on createRole and replaceRoleGrants (prevents PRM-13 bypass)', async () => {
    await expect(
      controller.createRole(tenantId, undefined, {
        roleName: 'CUSTOM_ROLE',
        permissionStrings: ['core-hr:employees:read'],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.createRole(
        tenantId,
        { ...actor, userId: '   ' },
        {
          roleName: 'CUSTOM_ROLE',
          permissionStrings: ['core-hr:employees:read'],
        },
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.replaceRoleGrants(tenantId, undefined, roleId, {
        grants: [
          {
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'SELF',
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);

    expect(authIamService.createRole).not.toHaveBeenCalled();
    expect(authIamService.replaceRoleGrants).not.toHaveBeenCalled();
  });

  it('fails closed when tenant or actor context is missing on exportRoles, evaluate, and break-glass endpoints', async () => {
    await expect(controller.exportRoles(null)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(controller.exportRoles('   ')).rejects.toThrow(
      ForbiddenException,
    );

    await expect(
      controller.createRole('   ', actor, {
        roleName: 'CUSTOM_ROLE',
        permissionStrings: [],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.evaluate(tenantId, undefined, {
        permissionTarget: 'core-hr:employees:read',
        requestedScope: 'SELF',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.requestBreakGlass(tenantId, undefined, {
        reason: 'Emergency payroll review before cutoff',
        ttlMinutes: 30,
        grantedScopes: ['payroll:cycles:approve'],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.approveBreakGlass(tenantId, undefined, leaseId),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.revokeBreakGlass(tenantId, undefined, leaseId, {}),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks creating a custom role using any reserved system role name (case-insensitive)', async () => {
    for (const reserved of [' owner ', 'HR_ADMIN', 'hr_admin', 'Branch_Manager', 'employee']) {
      await expect(
        controller.createRole(tenantId, actor, {
          roleName: reserved,
          permissionStrings: ['core-hr:employees:read'],
        }),
      ).rejects.toThrow(ForbiddenException);
    }

    expect(authIamService.createRole).not.toHaveBeenCalled();
  });

  it('rejects arbitrary/unknown permission strings outside permissions.catalog.ts on createRole and replaceRoleGrants', async () => {
    await expect(
      controller.createRole(tenantId, actor, {
        roleName: 'CUSTOM_BAD',
        permissionStrings: ['foo:bar:baz'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.createRole(tenantId, actor, {
        roleName: 'CUSTOM_BAD_DENY',
        permissionStrings: ['!unknown:perm:write'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.replaceRoleGrants(tenantId, actor, roleId, {
        grants: [
          {
            effect: 'ALLOW',
            permissionTarget: 'payrol:cycles:read',
            scopeTier: 'TENANT',
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    expect(authIamService.createRole).not.toHaveBeenCalled();
    expect(authIamService.replaceRoleGrants).not.toHaveBeenCalled();
  });

  it('normalizes/deduplicates valid catalog permissions on createRole, forwards actor.userId, and writes ROLE_CREATED WORM audit', async () => {
    authIamService.createRole.mockResolvedValue({
      roleId,
      tenantId,
      roleName: 'PAYROLL_VIEWER',
      permissionStrings: ['payroll:cycles:read', '!payroll:cycles:approve'],
      roleVersion: 1,
      isSystemDefault: false,
      grants: [],
    });

    await controller.createRole(tenantId, actor, {
      roleName: ' PAYROLL_VIEWER ',
      permissionStrings: [
        'payroll:cycles:read',
        '!  payroll:cycles:approve',
        'payroll:cycles:read',
      ],
    });

    expect(authIamService.createRole).toHaveBeenCalledWith(
      tenantId,
      'PAYROLL_VIEWER',
      ['payroll:cycles:read', '!payroll:cycles:approve'],
      actor.userId,
    );
    expect(dynamicRbac.recordRoleCreatedAudit).toHaveBeenCalledWith({
      tenantId,
      actorUserId: actor.userId,
      roleId,
      roleName: 'PAYROLL_VIEWER',
      permissionStrings: ['payroll:cycles:read', '!payroll:cycles:approve'],
    });
  });

  it('exports UTF-8 BOM CWE-1236-safe CSV with strict tenant isolation, Khmer Unicode, ABAC summary, and empty/legacy role handling', async () => {
    const updatedAt = new Date('2026-12-29T04:00:00.000Z');
    authIamService.listRoles.mockResolvedValue([
      {
        roleId: '00000000-0000-0000-0000-000000000101',
        tenantId,
        roleName: '=Evil Role អ្នកគ្រប់គ្រង',
        permissionStrings: [],
        roleVersion: 3,
        isSystemDefault: false,
        updatedAt,
        grants: [
          {
            grantId: '00000000-0000-0000-0000-000000000201',
            tenantId,
            roleId: '00000000-0000-0000-0000-000000000101',
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'BRANCH',
            conditionsJson: {
              hourUtc: { lte: 17, gte: 8 },
              branchId: 'BRANCH-PP-01',
            },
            version: 1,
          },
          {
            // Cross-tenant grant injected by hypothetical repo bug -> MUST be stripped!
            grantId: '00000000-0000-0000-0000-000000000202',
            tenantId: otherTenantId,
            roleId: '00000000-0000-0000-0000-000000000101',
            effect: 'ALLOW',
            permissionTarget: 'payroll:exports:read',
            scopeTier: 'TENANT',
            conditionsJson: null,
            version: 2,
          },
        ],
      },
      {
        roleId: '00000000-0000-0000-0000-000000000102',
        tenantId,
        roleName: ' +FormulaName',
        permissionStrings: ['!payroll:cycles:approve'],
        roleVersion: 1,
        isSystemDefault: true,
        updatedAt: '2026-12-28T10:30:00.000Z',
        grants: [],
      },
      {
        roleId: '00000000-0000-0000-0000-000000000103',
        tenantId,
        roleName: 'EMPTY_CUSTOM_ROLE',
        permissionStrings: [],
        roleVersion: 1,
        isSystemDefault: false,
        grants: [],
      },
      {
        // Cross-tenant role injected by hypothetical repo bug -> MUST be stripped!
        roleId: '00000000-0000-0000-0000-000000000199',
        tenantId: otherTenantId,
        roleName: 'LEAKED_TENANT_B_ROLE',
        permissionStrings: ['*:*'],
        roleVersion: 1,
        isSystemDefault: true,
        grants: [],
      },
    ]);

    const csv = await controller.exportRoles(tenantId);

    // 1. Starts with exact UTF-8 BOM for lossless Khmer Unicode in Excel
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    const lines = csv.slice(1).split('\r\n');

    // 2. Exact canonical 8-column header row
    expect(lines[0]).toBe(ROLES_EXPORT_CSV_HEADERS.join(','));
    expect(lines).toHaveLength(4); // header + 3 tenant rows (cross-tenant role & grant excluded)

    // 3. Cross-tenant data completely absent
    expect(csv).not.toContain('LEAKED_TENANT_B_ROLE');
    expect(csv).not.toContain('payroll:exports:read');

    // 4. Formula injection neutralized (both '=' and leading-whitespace '+') & Khmer preserved
    expect(csv).toContain("'=EVIL_ROLE_អ្នកគ្រប់គ្រង");
    expect(csv).toContain("'=Evil Role អ្នកគ្រប់គ្រង");
    expect(csv).toContain("'+FORMULANAME,' +FormulaName");

    // 5. ABAC condition summary is deterministic (sorted keys) and updatedAt formatted cleanly
    expect(csv).toContain(
      '"branchId=BRANCH-PP-01; hourUtc={""gte"":8,""lte"":17}"',
    );
    expect(csv).toContain('2026-12-29T04:00:00.000Z');
    expect(csv).toContain('2026-12-28T10:30:00.000Z');

    // 6. Legacy permissionStrings fallback & empty custom role rows present
    expect(csv).toContain('true,payroll:cycles:approve,DENY,TENANT,,2026-12-28T10:30:00.000Z');
    expect(csv).toContain('EMPTY_CUSTOM_ROLE,EMPTY_CUSTOM_ROLE,false,,,,,');
  });

  it('neutralizes formula injection inside ABAC conditions summary cleanly', () => {
    const summary = summarizeAbacConditions({
      '=badKey': 'val',
      department: 'FINANCE',
    });
    expect(summary).toBe('=badKey=val; department=FINANCE');
  });
});
