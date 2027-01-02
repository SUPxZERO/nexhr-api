import 'reflect-metadata';
import { inflateRawSync } from 'node:zlib';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { firstValueFrom } from 'rxjs';
import {
  ALLOW_AUTHENTICATED_KEY,
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
} from '../../../common/decorators';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  inspectZipSafety,
  parseSpreadsheetUpload,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe } from '../../../common/utils/uuid.util';
import type { AuthIamService } from '../services/auth-iam.service';
import {
  RBAC_UPDATED_EVENT,
  type DynamicRbacEngineService,
} from '../services/sub-modules/dynamic-rbac-engine.service';
import type { RbacManagementService } from '../services/sub-modules/rbac-management.service';
import {
  ROLES_EXPORT_CONTENT_DISPOSITION,
  ROLES_EXPORT_CSV_HEADERS,
  summarizeAbacConditions,
} from './dto/rbac-export.dto';
import { RbacController } from './rbac.controller';

const SWAGGER_API_PRODUCES = 'swagger/apiProduces';
const SWAGGER_API_RESPONSE = 'swagger/apiResponse';
const SWAGGER_API_PARAMETERS = 'swagger/apiParameters';

function createMockSpreadsheetResponse() {
  const headers: Record<string, string> = {};
  let body: Buffer | string | undefined;
  const res: SpreadsheetHttpResponseLike = {
    setHeader: (name, value) => {
      headers[name] = value;
    },
    send: (payload) => {
      body = payload;
    },
  };
  return { res, headers, getBody: () => body };
}

function readZipXmlEntries(zipBuf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let eocdPos = -1;
  for (
    let pos = zipBuf.byteLength - 22;
    pos >= Math.max(0, zipBuf.byteLength - 22 - 65535);
    pos -= 1
  ) {
    if (zipBuf.readUInt32LE(pos) === 0x06054b50) {
      eocdPos = pos;
      break;
    }
  }
  if (eocdPos < 0) return out;
  const totalEntries = zipBuf.readUInt16LE(eocdPos + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compSize = zipBuf.readUInt32LE(cursor + 20);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localOffset = zipBuf.readUInt32LE(cursor + 42);
    const name = zipBuf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;
    if (!name.endsWith('.xml')) continue;
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const slice = zipBuf.subarray(dataStart, dataStart + compSize);
    out[name] = (method === 8 ? inflateRawSync(slice) : slice).toString('utf8');
  }
  return out;
}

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

    // Verify GET /roles/export Swagger dual XLSX+CSV metadata & format query param
    const exportProduces = Reflect.getMetadata(
      SWAGGER_API_PRODUCES,
      RbacController.prototype.exportRoles,
    ) as string[] | undefined;
    expect(exportProduces).toEqual([XLSX_MIME_TYPE, CSV_MIME_TYPE]);

    const exportResponses = Reflect.getMetadata(
      SWAGGER_API_RESPONSE,
      RbacController.prototype.exportRoles,
    ) as
      | Record<
          string,
          { content?: Record<string, { schema?: Record<string, unknown> }> }
        >
      | undefined;
    expect(exportResponses?.['200']?.content?.[XLSX_MIME_TYPE]?.schema).toEqual(
      { type: 'string', format: 'binary' },
    );
    expect(exportResponses?.['200']?.content?.[CSV_MIME_TYPE]?.schema).toEqual({
      type: 'string',
    });

    const exportParams = Reflect.getMetadata(
      SWAGGER_API_PARAMETERS,
      RbacController.prototype.exportRoles,
    ) as
      | Array<{ name?: string; in?: string; schema?: { enum?: string[] } }>
      | undefined;
    expect(exportParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'format',
          in: 'query',
          schema: expect.objectContaining({ enum: ['xlsx', 'csv'] }),
        }),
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
    const mockRes = createMockSpreadsheetResponse();
    await expect(controller.exportRoles(null, mockRes.res)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(controller.exportRoles('   ', mockRes.res)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      controller.exportRoles(tenantId, mockRes.res, 'pdf'),
    ).rejects.toThrow(BadRequestException);
    expect(authIamService.listRoles).not.toHaveBeenCalled();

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

  it('exports styled .xlsx by default (PK\\x03\\x04, frozen header, autoFilter, Khmer, CWE-1236, tenant isolation) AND supports ?format=csv fallback', async () => {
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

    // A) Default format -> styled .xlsx workbook
    const xlsxRes = createMockSpreadsheetResponse();
    await controller.exportRoles(tenantId, xlsxRes.res);

    expect(xlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
    expect(xlsxRes.headers['Content-Disposition']).toContain(
      'nexhr-roles-grants.xlsx',
    );
    expect(xlsxRes.headers['Cache-Control']).toBe('no-store');
    expect(xlsxRes.headers['X-Content-Type-Options']).toBe('nosniff');

    const xlsxBuf = xlsxRes.getBody();
    expect(Buffer.isBuffer(xlsxBuf)).toBe(true);
    const buf = xlsxBuf as Buffer;
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
    expect(inspectZipSafety(buf).entryCount).toBeGreaterThan(3);

    const parsedXlsx = await parseSpreadsheetUpload(
      { buffer: buf, fileName: 'nexhr-roles-grants.xlsx' },
      { maxRows: 100, headerRowNumber: 3 },
    );
    expect(parsedXlsx.headers).toEqual([
      'Role Key',
      'Role Name',
      'System Role',
      'Permission Target',
      'Effect',
      'Scope Tier',
      'ABAC Conditions',
      'Updated At (UTC)',
    ]);
    expect(parsedXlsx.totalRows).toBe(3);

    const allXml = Object.values(readZipXmlEntries(buf)).join('\n');
    expect(allXml).toContain('NEXHR Roles &amp; Permission Grants');
    expect(allXml).toContain('ySplit="3"');
    expect(allXml).toContain('<autoFilter');
    expect(allXml).not.toContain('LEAKED_TENANT_B_ROLE');
    expect(allXml).not.toContain('payroll:exports:read');

    const roleNames = parsedXlsx.rows.map((r) => r.values['Role Name']);
    expect(roleNames).toContain("'=Evil Role អ្នកគ្រប់គ្រង");
    expect(roleNames).toContain("' +FormulaName");
    expect(roleNames).toContain('EMPTY_CUSTOM_ROLE');

    // B) ?format=csv fallback -> UTF-8 BOM CSV
    const csvRes = createMockSpreadsheetResponse();
    await controller.exportRoles(tenantId, csvRes.res, 'csv');

    expect(csvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
    expect(csvRes.headers['Content-Disposition']).toContain(
      'nexhr-roles-grants.csv',
    );
    expect(csvRes.headers['Cache-Control']).toBe('no-store');
    expect(csvRes.headers['X-Content-Type-Options']).toBe('nosniff');

    const csv = csvRes.getBody() as string;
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
    expect(csv).toContain(
      'true,payroll:cycles:approve,DENY,TENANT,,2026-12-28T10:30:00.000Z',
    );
    expect(csv).toContain('EMPTY_CUSTOM_ROLE,EMPTY_CUSTOM_ROLE,false,,,,,');
  });

  it('neutralizes formula injection inside ABAC conditions summary cleanly', () => {
    const summary = summarizeAbacConditions({
      '=badKey': 'val',
      department: 'FINANCE',
    });
    expect(summary).toBe('=badKey=val; department=FINANCE');
  });

  it('streams tenant-isolated SSE rbac:updated events and guards all Phase 1B RBAC Studio endpoints with StrictUuidPipe & Sensitive permissions', async () => {
    const emitter = new EventEmitter2();
    const rbacMgmt = {
      getCatalog: vi.fn().mockReturnValue({
        modules: [],
        tree: [],
        presets: [],
        piiTiers: ['BASIC_DIRECTORY', 'IDENTITY_BANKING', 'COMPENSATION_PAYROLL'],
      }),
      updateRole: vi.fn(),
      deleteRole: vi.fn(),
      cloneRole: vi.fn(),
      resetRoleToDefault: vi.fn(),
      listTenantUsers: vi.fn(),
      assignUserRoles: vi.fn(),
      simulateAccess: vi.fn(),
    };
    const studioController = new RbacController(
      authIamService as unknown as AuthIamService,
      dynamicRbac as unknown as DynamicRbacEngineService,
      rbacMgmt as unknown as RbacManagementService,
      emitter,
    );

    // 1. SSE filters strictly by active tenantId
    const nextEventPromise = firstValueFrom(
      studioController.streamRbacEvents(tenantId),
    );
    emitter.emit(RBAC_UPDATED_EVENT, {
      tenantId: otherTenantId,
      rbacVersion: 99,
      updatedAt: '2026-12-30T00:00:00.000Z',
    });
    emitter.emit(RBAC_UPDATED_EVENT, {
      tenantId,
      rbacVersion: 5,
      updatedAt: '2026-12-30T00:01:00.000Z',
    });
    const sseMsg = await nextEventPromise;
    expect(sseMsg).toEqual({
      type: 'rbac:updated',
      data: {
        type: 'rbac:updated',
        rbacVersion: 5,
        updatedAt: '2026-12-30T00:01:00.000Z',
      },
    });

    // 2. SSE and catalog routes require authentication (@AllowAuthenticated)
    expect(
      Reflect.getMetadata(
        ALLOW_AUTHENTICATED_KEY,
        RbacController.prototype.streamRbacEvents,
      ),
    ).toBe(true);
    expect(
      Reflect.getMetadata(
        ALLOW_AUTHENTICATED_KEY,
        RbacController.prototype.getRbacCatalog,
      ),
    ).toBe(true);
    expect(studioController.getRbacCatalog().piiTiers).toHaveLength(3);

    // 3. New privileged studio routes declare Sensitive @RequirePermission
    const studioPermissions: Record<string, PermissionRequirement> = {
      updateRole: {
        target: 'rbac:roles:write',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
      deleteRole: {
        target: 'rbac:roles:write',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
      cloneRole: {
        target: 'rbac:roles:write',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
      resetRoleToDefault: {
        target: 'rbac:grants:write',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
      listRbacUsers: { target: 'rbac:roles:read', scope: 'TENANT' },
      assignUserRoles: {
        target: 'rbac:grants:write',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      },
      simulate: { target: 'rbac:evaluate', scope: 'TENANT' },
    };
    for (const [methodName, expected] of Object.entries(studioPermissions)) {
      const handler = (
        RbacController.prototype as unknown as Record<string, unknown>
      )[methodName];
      expect(
        Reflect.getMetadata(REQUIRE_PERMISSION_KEY, handler as object),
        `${methodName} permission metadata mismatch`,
      ).toEqual(expected);
    }

    // 4. Rejects malformed UUIDs on new parameterized endpoints
    await expect(
      studioController.updateRole(tenantId, actor, 'bad-uuid', {
        roleName: 'NEW_NAME',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      studioController.assignUserRoles(tenantId, actor, 'bad-uuid', {
        roles: [{ roleId }],
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
