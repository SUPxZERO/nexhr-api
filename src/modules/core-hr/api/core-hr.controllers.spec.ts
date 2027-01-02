import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import {
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
} from '../../../common/decorators';
import {
  BulkItemStatus,
  MAX_BULK_ITEMS,
} from '../../../common/dto/bulk-action.dto';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe } from '../../../common/utils/uuid.util';
import { CoreHrService } from '../services/core-hr.service';
import { ContractsController } from './contracts.controller';
import {
  resolveRbacContext,
  requireTenant,
  requireActorUser,
} from './core-hr-context.util';
import { DepartmentsController } from './departments.controller';
import * as CoreHrDtos from './dto/core-hr.dto';
import { EmployeesController } from './employees.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const BRANCH_A = '22222222-2222-4222-8222-222222222221';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';
const DEPT_A = '33333333-3333-4333-8333-333333333331';
const DEPT_B = '33333333-3333-4333-8333-333333333332';
const EMP_A = '44444444-4444-4444-8444-444444444441';
const USER_A = '55555555-5555-4555-8555-555555555551';

const SWAGGER_API_PRODUCES = 'swagger/apiProduces';
const SWAGGER_API_RESPONSE = 'swagger/apiResponse';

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

const mockUser: AuthenticatedUser = {
  userId: USER_A,
  email: 'user@jl-enterprise.kh',
  tenantId: TENANT_ID,
  sessionId: '66666666-6666-4666-8666-666666666661',
  tokenVersion: 1,
  roleKeys: ['EMPLOYEE'],
};

describe('CoreHR Controllers — GROUP Scope Fail-Closed, Minimum Scope SELF & Zero Bare Object DTOs', () => {
  describe('resolveRbacContext fail-closed & GROUP scope', () => {
    it('fails closed (403) when BRANCH-scoped actor lacks actorBranchId', () => {
      expect(() =>
        resolveRbacContext(
          {
            rbacContext: {
              effectiveScope: 'BRANCH',
              actorUserId: USER_A,
              actorBranchId: null,
            },
          },
          mockUser,
        ),
      ).toThrow(ForbiddenException);
    });

    it('fails closed (403) when GROUP-scoped actor lacks actorDepartmentId', () => {
      expect(() =>
        resolveRbacContext(
          {
            rbacContext: {
              effectiveScope: 'GROUP',
              actorUserId: USER_A,
              actorDepartmentId: null,
            },
          },
          mockUser,
        ),
      ).toThrow(ForbiddenException);
    });

    it('fails closed (403) for whitespace-only tenantId, userId, or scope bindings', () => {
      expect(() => requireTenant('   ')).toThrow(ForbiddenException);
      expect(() =>
        requireActorUser({ ...mockUser, userId: '   ' }),
      ).toThrow(ForbiddenException);
      expect(() =>
        resolveRbacContext(
          {
            rbacContext: {
              effectiveScope: 'BRANCH',
              actorUserId: USER_A,
              actorBranchId: '   ',
            },
          },
          mockUser,
        ),
      ).toThrow(ForbiddenException);
      expect(() =>
        resolveRbacContext(
          {
            rbacContext: {
              effectiveScope: 'GROUP',
              actorUserId: USER_A,
              actorDepartmentId: '   ',
            },
          },
          mockUser,
        ),
      ).toThrow(ForbiddenException);
    });

    it('narrows listEmployees and blocks cross-department getEmployeeById for GROUP scope', async () => {
      const listEmployeesPage = vi.fn().mockResolvedValue({
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25, total: 0 },
      });
      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_A,
        userId: '99999999-9999-4999-8999-999999999999',
        branchId: BRANCH_A,
        departmentId: DEPT_B,
      });
      const controller = new EmployeesController({
        listEmployeesPage,
        getEmployeeById,
      } as unknown as CoreHrService);

      const envelope = await controller.listEmployees(
        TENANT_ID,
        mockUser,
        {
          rbacContext: {
            effectiveScope: 'GROUP',
            actorUserId: USER_A,
            actorDepartmentId: DEPT_A,
          },
        },
        { q: 'សុភា', includeFacets: 'true', sortBy: 'fullNameEn' },
      );
      expect(envelope.items).toEqual([]);
      expect(envelope.pageInfo).toEqual({
        nextCursor: null,
        hasNextPage: false,
        limit: 25,
        total: 0,
      });
      expect(listEmployeesPage).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({
          departmentId: DEPT_A,
          q: 'សុភា',
          includeFacets: true,
          sortBy: 'fullNameEn',
          limit: 25,
        }),
        {
          includeSensitive: false,
          hasIdentityBankingPii: false,
          hasCompensationPayrollPii: false,
        },
      );

      // Querying another department explicitly under GROUP scope throws 403
      expect(() =>
        controller.listEmployees(
          TENANT_ID,
          mockUser,
          {
            rbacContext: {
              effectiveScope: 'GROUP',
              actorUserId: USER_A,
              actorDepartmentId: DEPT_A,
            },
          },
          { departmentId: DEPT_B },
        ),
      ).toThrow(ForbiddenException);

      // Reading an employee in DEPT_B under GROUP(DEPT_A) throws 403
      await expect(
        controller.getEmployeeById(
          TENANT_ID,
          mockUser,
          {
            rbacContext: {
              effectiveScope: 'GROUP',
              actorUserId: USER_A,
              actorDepartmentId: DEPT_A,
            },
          },
          EMP_A,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('enforces GROUP and BRANCH scope on ContractsController.listContracts', async () => {
      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_A,
        userId: null,
        branchId: BRANCH_B,
        departmentId: DEPT_B,
      });
      const listContracts = vi.fn().mockResolvedValue([]);
      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
      } as unknown as CoreHrService);

      await expect(
        controller.listContracts(
          TENANT_ID,
          mockUser,
          {
            rbacContext: {
              effectiveScope: 'BRANCH',
              actorUserId: USER_A,
              actorBranchId: BRANCH_A,
            },
          },
          EMP_A,
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        controller.listContracts(
          TENANT_ID,
          mockUser,
          {
            rbacContext: {
              effectiveScope: 'GROUP',
              actorUserId: USER_A,
              actorDepartmentId: DEPT_A,
            },
          },
          EMP_A,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('removes duplicate POST /employees/import-opening-balances alias and keeps opening-balances/import', () => {
      expect('importOpeningBalances' in EmployeesController.prototype).toBe(
        false,
      );
      expect(
        typeof EmployeesController.prototype.importOpeningBalancesByCode,
      ).toBe('function');
    });

    it('declares minimum scope SELF on GET /employees, /employees/org-tree, /employees/:id, /employees/:id/fdc-tenure & /contracts', () => {
      const readMeta = (proto: object, method: string): PermissionRequirement =>
        Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          (proto as Record<string, object>)[method],
        );

      expect(
        readMeta(EmployeesController.prototype, 'listEmployees').scope,
      ).toBe('SELF');
      expect(readMeta(EmployeesController.prototype, 'getOrgTree').scope).toBe(
        'SELF',
      );
      expect(
        readMeta(EmployeesController.prototype, 'getEmployeeById').scope,
      ).toBe('SELF');
      expect(
        readMeta(EmployeesController.prototype, 'evaluateFdcTenure').scope,
      ).toBe('SELF');
      expect(
        readMeta(ContractsController.prototype, 'listContracts').scope,
      ).toBe('SELF');
    });
  });

  describe('OpenAPI DTO metadata verification — 0 bare type: object properties', () => {
    it('ensures every DTO class in core-hr.dto.ts avoids bare Object/[Object] and explicitly types all nullable union fields', () => {
      const violations: string[] = [];

      for (const [exportName, exportedVal] of Object.entries(CoreHrDtos)) {
        if (
          typeof exportedVal !== 'function' ||
          !exportName.endsWith('Dto') ||
          !exportedVal.prototype
        ) {
          continue;
        }
        const propKeys: string[] =
          Reflect.getMetadata(
            'swagger/apiModelPropertiesArray',
            exportedVal.prototype,
          ) ?? [];

        for (const rawKey of propKeys) {
          const propName = rawKey.startsWith(':') ? rawKey.slice(1) : rawKey;
          const meta = Reflect.getMetadata(
            'swagger/apiModelProperties',
            exportedVal.prototype,
            propName,
          ) as Record<string, unknown> | undefined;
          if (!meta) continue;

          if (meta.type === Object) {
            violations.push(`${exportName}.${propName} uses bare Object`);
          }
          if (
            Array.isArray(meta.type) &&
            (meta.type[0] === Object || meta.type[0] === 'object')
          ) {
            violations.push(`${exportName}.${propName} uses bare [Object]`);
          }
          if (meta.type === 'object' && !meta.additionalProperties) {
            violations.push(
              `${exportName}.${propName} uses type: 'object' without additionalProperties`,
            );
          }
        }
      }

      // Also verify every `| null` property in core-hr.dto.ts has an explicit `type:` in its @ApiProperty* decorator
      // so TypeScript `emitDecoratorMetadata` never emits `design:type = Object` during `openapi:export`.
      const dtoSource = readFileSync(
        join(__dirname, 'dto', 'core-hr.dto.ts'),
        'utf8',
      );
      const lines = dtoSource.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (
          /^[a-zA-Z0-9_]+[?!]?:\s*[^;]*\|\s*null\s*;$/.test(line)
        ) {
          // Walk backwards to enclosing @ApiProperty / @ApiPropertyOptional block
          let decoratorBlock = '';
          for (let j = i - 1; j >= Math.max(0, i - 12); j -= 1) {
            decoratorBlock = `${lines[j]}\n${decoratorBlock}`;
            if (lines[j].includes('@ApiProperty')) break;
          }
          if (!/\btype\s*:/.test(decoratorBlock)) {
            violations.push(
              `core-hr.dto.ts:${i + 1} nullable union property missing explicit type: -> ${line}`,
            );
          }
        }
      }

      expect(violations).toEqual([]);
    });
  });

  describe('Wave 3: COM-01 StrictUuidPipe, CHR-04 Audit/Masking, Route Order, Exports/Templates & Bulk Actions', () => {
    it('registers static routes (export, import-template, opening-balances/template, bulk) BEFORE parameterized :id routes', () => {
      const methodNames = Object.getOwnPropertyNames(
        EmployeesController.prototype,
      ).filter((name) => name !== 'constructor');
      const paths = methodNames
        .map((name) => ({
          name,
          path: Reflect.getMetadata(
            PATH_METADATA,
            (EmployeesController.prototype as unknown as Record<string, object>)[
              name
            ],
          ) as string | undefined,
        }))
        .filter((entry) => entry.path !== undefined);

      const idIndex = paths.findIndex((p) => p.path === ':id');
      expect(idIndex).toBeGreaterThan(0);

      for (const staticPath of [
        'export',
        'import-template',
        'opening-balances/template',
        'bulk',
        'import-csv',
        'opening-balances/import',
      ]) {
        const idx = paths.findIndex((p) => p.path === staticPath);
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(idIndex);
      }
    });

    it('binds StrictUuidPipe on all :id routes and rejects malformed UUIDs with 400 BadRequestException (COM-01)', async () => {
      const idMethods = [
        'getEmployeeById',
        'updateEmployee',
        'evaluateFdcTenure',
        'saveOpeningBalances',
        'executeOffboardingBundle',
      ] as const;

      for (const method of idMethods) {
        const routeArgs = Reflect.getMetadata(
          ROUTE_ARGS_METADATA,
          EmployeesController,
          method,
        ) as Record<string, { pipes?: unknown[] }> | undefined;
        const pipes = Object.values(routeArgs ?? {}).flatMap(
          (arg) => arg.pipes ?? [],
        );
        expect(
          pipes.some((pipe) => pipe instanceof StrictUuidPipe),
        ).toBe(true);
      }

      const controller = new EmployeesController({} as unknown as CoreHrService);
      const tenantRbacReq = {
        rbacContext: { effectiveScope: 'TENANT' as const, actorUserId: USER_A },
      };

      await expect(
        controller.getEmployeeById(TENANT_ID, mockUser, tenantRbacReq, 'bad-id'),
      ).rejects.toThrow(BadRequestException);
      expect(() =>
        controller.updateEmployee(TENANT_ID, mockUser, 'bad-id', {}),
      ).toThrow(BadRequestException);
      await expect(
        controller.evaluateFdcTenure(
          TENANT_ID,
          mockUser,
          tenantRbacReq,
          'bad-id',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(() =>
        controller.saveOpeningBalances(TENANT_ID, mockUser, 'bad-id', {
          opening6mWageHistory: [],
          openingWorkedDaysInSemester: 0,
          openingLeaveBalances: [],
        }),
      ).toThrow(BadRequestException);
      expect(() =>
        controller.executeOffboardingBundle(
          TENANT_ID,
          mockUser,
          tenantRbacReq,
          'bad-id',
          { terminationDate: '2026-12-31', departureReason: 'RESIGNATION' },
        ),
      ).toThrow(BadRequestException);
    });

    it('declares dual XLSX+CSV Swagger metadata and enforces RBAC scoping + Dynamic RBAC salary masking on GET /employees/export', async () => {
      const fakeXlsx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
      const exportEmployeesXlsx = vi.fn().mockResolvedValue(fakeXlsx);
      const exportEmployeesCsv = vi.fn().mockResolvedValue(`${UTF8_BOM}h\r\nv`);
      const controller = new EmployeesController({
        exportEmployeesXlsx,
        exportEmployeesCsv,
      } as unknown as CoreHrService);

      expect(
        Reflect.getMetadata(
          SWAGGER_API_PRODUCES,
          EmployeesController.prototype.exportEmployees,
        ),
      ).toEqual([XLSX_MIME_TYPE, CSV_MIME_TYPE]);
      const exportResponses = Reflect.getMetadata(
        SWAGGER_API_RESPONSE,
        EmployeesController.prototype.exportEmployees,
      ) as Record<string, { content?: Record<string, unknown> }>;
      expect(exportResponses['200']?.content?.[XLSX_MIME_TYPE]).toBeDefined();
      expect(exportResponses['200']?.content?.[CSV_MIME_TYPE]).toBeDefined();

      const perm = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        EmployeesController.prototype.exportEmployees,
      ) as PermissionRequirement;
      expect(perm.target).toBe('core-hr:employees:read');
      expect(perm.scope).toBe('SELF');

      // Default format -> .xlsx with forced branchId and includeSensitive=false when no Sensitive grant
      const xlsxRes = createMockSpreadsheetResponse();
      await controller.exportEmployees(
        TENANT_ID,
        mockUser,
        {
          rbacContext: {
            effectiveScope: 'BRANCH',
            actorUserId: USER_A,
            actorBranchId: BRANCH_A,
            hasSensitiveSalaryGrant: false,
          },
        },
        { q: 'សុខ', status: 'ACTIVE' },
        xlsxRes.res,
      );
      expect(xlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
      expect(xlsxRes.headers['Cache-Control']).toBe('no-store');
      expect(xlsxRes.headers['X-Content-Type-Options']).toBe('nosniff');
      expect(xlsxRes.headers['Content-Disposition']).toContain(
        'nexhr-employees.xlsx',
      );
      expect(xlsxRes.getBody()).toBe(fakeXlsx);
      expect(exportEmployeesXlsx).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({
          branchId: BRANCH_A,
          q: 'សុខ',
          status: 'ACTIVE',
        }),
        {
          includeSensitive: false,
          hasIdentityBankingPii: false,
          hasCompensationPayrollPii: false,
        },
      );

      // ?format=csv fallback -> UTF-8 BOM CSV
      const csvRes = createMockSpreadsheetResponse();
      await controller.exportEmployees(
        TENANT_ID,
        mockUser,
        {
          rbacContext: {
            effectiveScope: 'BRANCH',
            actorUserId: USER_A,
            actorBranchId: BRANCH_A,
            hasSensitiveSalaryGrant: false,
          },
        },
        { q: 'សុខ', status: 'ACTIVE', format: 'csv' },
        csvRes.res,
      );
      expect(csvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
      expect(csvRes.headers['Content-Disposition']).toContain(
        'nexhr-employees.csv',
      );
      expect((csvRes.getBody() as string).startsWith(UTF8_BOM)).toBe(true);
      expect(exportEmployeesCsv).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({
          branchId: BRANCH_A,
          q: 'សុខ',
          status: 'ACTIVE',
        }),
        {
          includeSensitive: false,
          hasIdentityBankingPii: false,
          hasCompensationPayrollPii: false,
        },
      );

      // BRANCH actor attempting to export BRANCH_B fails closed (403)
      await expect(
        controller.exportEmployees(
          TENANT_ID,
          mockUser,
          {
            rbacContext: {
              effectiveScope: 'BRANCH',
              actorUserId: USER_A,
              actorBranchId: BRANCH_A,
            },
          },
          { branchId: BRANCH_B },
          createMockSpreadsheetResponse().res,
        ),
      ).rejects.toThrow(ForbiddenException);

      // Malformed query UUID or unsupported format rejected with 400
      await expect(
        controller.exportEmployees(
          TENANT_ID,
          mockUser,
          {
            rbacContext: {
              effectiveScope: 'TENANT',
              actorUserId: USER_A,
            },
          },
          { branchId: 'not-a-uuid' },
          createMockSpreadsheetResponse().res,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        controller.exportEmployees(
          TENANT_ID,
          mockUser,
          {
            rbacContext: {
              effectiveScope: 'TENANT',
              actorUserId: USER_A,
            },
          },
          { format: 'pdf' },
          createMockSpreadsheetResponse().res,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('serves 2-sheet .xlsx (default) and UTF-8 BOM CSV (?format=csv) templates with no-store/nosniff headers', async () => {
      const fakeEmpXlsx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01]);
      const fakeObXlsx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x02]);
      const getEmployeesImportTemplateXlsx = vi
        .fn()
        .mockResolvedValue(fakeEmpXlsx);
      const getEmployeesImportTemplateCsv = vi
        .fn()
        .mockReturnValue(`${UTF8_BOM}employeeCode,fullNameKh\r\nEMP-0101,សុខ`);
      const getOpeningBalancesTemplateXlsx = vi
        .fn()
        .mockResolvedValue(fakeObXlsx);
      const getOpeningBalancesTemplateCsv = vi
        .fn()
        .mockReturnValue(
          `${UTF8_BOM}employeeCode,openingWorkedDaysInSemester\r\nEMP-0001,78`,
        );
      const controller = new EmployeesController({
        getEmployeesImportTemplateXlsx,
        getEmployeesImportTemplateCsv,
        getOpeningBalancesTemplateXlsx,
        getOpeningBalancesTemplateCsv,
      } as unknown as CoreHrService);

      for (const method of [
        'downloadImportTemplate',
        'downloadOpeningBalancesTemplate',
      ] as const) {
        const perm = Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          EmployeesController.prototype[method],
        ) as PermissionRequirement;
        expect(perm.target).toBe('core-hr:employees:read');
        expect(perm.scope).toBe('SELF');

        expect(
          Reflect.getMetadata(
            SWAGGER_API_PRODUCES,
            EmployeesController.prototype[method],
          ),
        ).toEqual([XLSX_MIME_TYPE, CSV_MIME_TYPE]);
        const responses = Reflect.getMetadata(
          SWAGGER_API_RESPONSE,
          EmployeesController.prototype[method],
        ) as Record<string, { content?: Record<string, unknown> }>;
        expect(responses['200']?.content?.[XLSX_MIME_TYPE]).toBeDefined();
        expect(responses['200']?.content?.[CSV_MIME_TYPE]).toBeDefined();
      }

      const empXlsxRes = createMockSpreadsheetResponse();
      await controller.downloadImportTemplate(TENANT_ID, empXlsxRes.res);
      expect(empXlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
      expect(empXlsxRes.headers['Content-Disposition']).toContain(
        'nexhr-employees-import-template.xlsx',
      );
      expect(empXlsxRes.headers['Cache-Control']).toBe('no-store');
      expect(empXlsxRes.headers['X-Content-Type-Options']).toBe('nosniff');
      expect(empXlsxRes.getBody()).toBe(fakeEmpXlsx);

      const empCsvRes = createMockSpreadsheetResponse();
      await controller.downloadImportTemplate(TENANT_ID, empCsvRes.res, 'csv');
      expect(empCsvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
      expect(empCsvRes.getBody() as string).toContain('employeeCode');

      const obXlsxRes = createMockSpreadsheetResponse();
      await controller.downloadOpeningBalancesTemplate(
        TENANT_ID,
        obXlsxRes.res,
      );
      expect(obXlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
      expect(obXlsxRes.headers['Content-Disposition']).toContain(
        'nexhr-opening-balances-template.xlsx',
      );
      expect(obXlsxRes.getBody()).toBe(fakeObXlsx);

      const obCsvRes = createMockSpreadsheetResponse();
      await controller.downloadOpeningBalancesTemplate(
        TENANT_ID,
        obCsvRes.res,
        'csv',
      );
      expect(obCsvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
      expect(obCsvRes.getBody() as string).toContain(
        'openingWorkedDaysInSemester',
      );

      await expect(
        controller.downloadImportTemplate(
          null,
          createMockSpreadsheetResponse().res,
        ),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.downloadOpeningBalancesTemplate(
          TENANT_ID,
          createMockSpreadsheetResponse().res,
          'pdf',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts fileBase64 (.xlsx) and legacy csvText on POST /employees/import-csv and POST /employees/opening-balances/import', async () => {
      const importEmployeesCsv = vi.fn().mockResolvedValue({
        dryRun: true,
        valid: true,
        totalRows: 1,
        validRows: 1,
        invalidRows: 0,
        createdCount: 0,
        auditId: null,
        rows: [],
      });
      const importOpeningBalancesSpreadsheet = vi.fn().mockResolvedValue({
        dryRun: true,
        total: 1,
        succeeded: 1,
        failed: 0,
        auditId: null,
        results: [],
      });
      const importOpeningBalances = vi.fn().mockResolvedValue({
        dryRun: false,
        total: 1,
        succeeded: 1,
        failed: 0,
        auditId: '99999999-9999-4999-8999-999999999991',
        results: [],
      });

      const controller = new EmployeesController({
        importEmployeesCsv,
        importOpeningBalancesSpreadsheet,
        importOpeningBalances,
      } as unknown as CoreHrService);

      // 1) POST /employees/import-csv rejects missing both fileBase64 and csvText
      expect(() =>
        controller.importEmployeesCsv(TENANT_ID, mockUser, { dryRun: true }),
      ).toThrow(BadRequestException);

      // Accepts fileBase64 + fileName without csvText
      await controller.importEmployeesCsv(TENANT_ID, mockUser, {
        fileBase64: Buffer.from('PK\x03\x04').toString('base64'),
        fileName: 'employees.xlsx',
        dryRun: true,
      });
      expect(importEmployeesCsv).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({
          fileName: 'employees.xlsx',
          dryRun: true,
        }),
        USER_A,
      );

      // 2) POST /employees/opening-balances/import rejects empty body AND dual items+fileBase64
      expect(() =>
        controller.importOpeningBalancesByCode(TENANT_ID, mockUser, {}),
      ).toThrow(BadRequestException);
      expect(() =>
        controller.importOpeningBalancesByCode(TENANT_ID, mockUser, {
          items: [
            {
              employeeCode: 'EMP-0001',
              opening6mWageHistory: [],
              openingWorkedDaysInSemester: 10,
              openingLeaveBalances: [],
            },
          ],
          fileBase64: 'UEsDBAo=',
        }),
      ).toThrow(BadRequestException);

      // Routes fileBase64 upload to importOpeningBalancesSpreadsheet
      await controller.importOpeningBalancesByCode(TENANT_ID, mockUser, {
        fileBase64: Buffer.from('PK\x03\x04').toString('base64'),
        fileName: 'opening.xlsx',
        dryRun: true,
      });
      expect(importOpeningBalancesSpreadsheet).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({
          fileName: 'opening.xlsx',
          dryRun: true,
        }),
        USER_A,
      );

      // Preserves legacy structured JSON items path
      await controller.importOpeningBalancesByCode(TENANT_ID, mockUser, {
        items: [
          {
            employeeCode: 'EMP-0001',
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 78,
            openingLeaveBalances: [],
          },
        ],
      });
      expect(importOpeningBalances).toHaveBeenCalledWith(
        TENANT_ID,
        [
          expect.objectContaining({
            employeeCode: 'EMP-0001',
            openingWorkedDaysInSemester: 78,
          }),
        ],
        USER_A,
        { dryRun: undefined },
      );
    });

    it('validates BulkEmployeesActionDto strictly and enforces BRANCH permission on POST /employees/bulk', async () => {
      const perm = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        EmployeesController.prototype.bulkUpdateEmployees,
      ) as PermissionRequirement;
      expect(perm.target).toBe('core-hr:employees:write');
      expect(perm.scope).toBe('BRANCH');

      const bulkUpdateEmployees = vi.fn().mockResolvedValue({
        total: 1,
        succeeded: 1,
        failed: 0,
        results: [
          {
            id: EMP_A,
            status: BulkItemStatus.SUCCEEDED,
            ok: true,
            errorCode: null,
            message: null,
          },
        ],
      });
      const controller = new EmployeesController({
        bulkUpdateEmployees,
      } as unknown as CoreHrService);

      const req = {
        rbacContext: {
          effectiveScope: 'BRANCH' as const,
          actorUserId: USER_A,
          actorBranchId: BRANCH_A,
        },
      };

      // Rejects case-insensitive duplicate UUIDs
      expect(() =>
        controller.bulkUpdateEmployees(TENANT_ID, mockUser, req, {
          ids: [EMP_A.toLowerCase(), EMP_A.toUpperCase()],
          action: 'CHANGE_STATUS',
          targetStatus: 'SUSPENDED',
        }),
      ).toThrow(BadRequestException);

      // Rejects > MAX_BULK_ITEMS (200)
      const overLimitIds = Array.from(
        { length: MAX_BULK_ITEMS + 1 },
        (_, i) => `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`,
      );
      expect(() =>
        controller.bulkUpdateEmployees(TENANT_ID, mockUser, req, {
          ids: overLimitIds,
          action: 'CHANGE_STATUS',
          targetStatus: 'ACTIVE',
        }),
      ).toThrow(BadRequestException);

      // Rejects missing targetBranchId for TRANSFER_BRANCH
      expect(() =>
        controller.bulkUpdateEmployees(TENANT_ID, mockUser, req, {
          ids: [EMP_A],
          action: 'TRANSFER_BRANCH',
        }),
      ).toThrow(BadRequestException);

      // Valid request forwards RBAC context & payload
      const res = await controller.bulkUpdateEmployees(
        TENANT_ID,
        mockUser,
        req,
        {
          ids: [EMP_A],
          action: 'CHANGE_STATUS',
          targetStatus: 'ON_LEAVE',
          reason: 'Annual leave batch',
        },
      );
      expect(res.succeeded).toBe(1);
      expect(bulkUpdateEmployees).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          ids: [EMP_A],
          action: 'CHANGE_STATUS',
          targetStatus: 'ON_LEAVE',
          reason: 'Annual leave batch',
          rbac: expect.objectContaining({
            effectiveScope: 'BRANCH',
            actorBranchId: BRANCH_A,
          }),
        }),
      );
    });

    it('forwards actorUserId on POST/PATCH/PUT and returns masked PII from saveOpeningBalancesView (CHR-04)', async () => {
      const createEmployee = vi.fn().mockResolvedValue({ employeeId: EMP_A });
      const updateEmployee = vi.fn().mockResolvedValue({ employeeId: EMP_A });
      const saveOpeningBalancesView = vi.fn().mockResolvedValue({
        employeeId: EMP_A,
        nationalIdMasked: '******6789',
        bankAccountMasked: '******4321',
      });
      const controller = new EmployeesController({
        createEmployee,
        updateEmployee,
        saveOpeningBalancesView,
      } as unknown as CoreHrService);

      await controller.createEmployee(TENANT_ID, mockUser, {
        branchId: BRANCH_A,
        departmentId: DEPT_A,
        employeeCode: 'JL-500',
        fullNameEn: 'Dara',
        fullNameKh: 'ដារ៉ា',
        hireDate: '2026-01-01',
      });
      expect(createEmployee).toHaveBeenCalledWith(
        expect.objectContaining({ actorUserId: USER_A }),
      );

      await controller.updateEmployee(TENANT_ID, mockUser, EMP_A, {
        fullNameEn: 'Dara Updated',
      });
      expect(updateEmployee).toHaveBeenCalledWith(
        TENANT_ID,
        EMP_A,
        expect.objectContaining({
          fullNameEn: 'Dara Updated',
          actorUserId: USER_A,
        }),
      );

      const saved = await controller.saveOpeningBalances(
        TENANT_ID,
        mockUser,
        EMP_A,
        {
          opening6mWageHistory: [],
          openingWorkedDaysInSemester: 78,
          openingLeaveBalances: [],
        },
      );
      expect(saveOpeningBalancesView).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          actorUserId: USER_A,
        }),
        { includeSensitive: true },
      );
      expect(saved.nationalIdMasked).toBe('******6789');
      expect(saved.bankAccountMasked).toBe('******4321');
    });

    it('forwards 3-Pack PII clearance flags on GET /employees, GET /employees/:id, and GET /employees/export', async () => {
      const listEmployeesPage = vi.fn().mockResolvedValue({
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25, total: 0 },
      });
      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_A,
        userId: USER_A,
        branchId: BRANCH_A,
        departmentId: DEPT_A,
      });
      const exportEmployeesCsv = vi.fn().mockResolvedValue(`${UTF8_BOM}h\r\n`);
      const controller = new EmployeesController({
        listEmployeesPage,
        getEmployeeById,
        exportEmployeesCsv,
      } as unknown as CoreHrService);

      const identityOnlyReq = {
        rbacContext: {
          effectiveScope: 'TENANT' as const,
          actorUserId: USER_A,
          hasIdentityBankingPii: true,
          hasCompensationPayrollPii: false,
        },
      };

      await controller.listEmployees(TENANT_ID, mockUser, identityOnlyReq, {});
      expect(listEmployeesPage).toHaveBeenLastCalledWith(
        TENANT_ID,
        expect.any(Object),
        {
          includeSensitive: false,
          hasIdentityBankingPii: true,
          hasCompensationPayrollPii: false,
        },
      );

      await controller.getEmployeeById(
        TENANT_ID,
        mockUser,
        identityOnlyReq,
        EMP_A,
      );
      expect(getEmployeeById).toHaveBeenLastCalledWith(TENANT_ID, EMP_A, {
        includeSensitive: false,
        hasIdentityBankingPii: true,
        hasCompensationPayrollPii: false,
      });

      await controller.exportEmployees(
        TENANT_ID,
        mockUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT' as const,
            actorUserId: USER_A,
            hasIdentityBankingPii: false,
            hasCompensationPayrollPii: true,
          },
        },
        { format: 'csv' },
        createMockSpreadsheetResponse().res,
      );
      expect(exportEmployeesCsv).toHaveBeenLastCalledWith(
        TENANT_ID,
        expect.any(Object),
        {
          includeSensitive: false,
          hasIdentityBankingPii: false,
          hasCompensationPayrollPii: true,
        },
      );
    });

    it('validates and forwards defaultRoleId & defaultApproverRef on POST/PATCH /departments', async () => {
      const ROLE_ID = '77777777-7777-4777-8777-777777777771';
      const createDepartment = vi.fn().mockResolvedValue({
        departmentId: DEPT_A,
        tenantId: TENANT_ID,
        branchId: BRANCH_A,
        parentDeptId: null,
        deptName: 'Engineering',
        costCenterCode: 'CC-ENG',
        defaultRoleId: ROLE_ID,
        defaultApproverRef: 'ROLE:DEPT_HEAD',
        version: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const updateDepartment = vi.fn().mockResolvedValue({
        departmentId: DEPT_A,
        tenantId: TENANT_ID,
        branchId: BRANCH_A,
        parentDeptId: null,
        deptName: 'Engineering',
        costCenterCode: 'CC-ENG',
        defaultRoleId: null,
        defaultApproverRef: null,
        version: 2,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const deptController = new DepartmentsController({
        createDepartment,
        updateDepartment,
      } as unknown as CoreHrService);

      await deptController.createDepartment(TENANT_ID, mockUser, {
        branchId: BRANCH_A,
        deptName: 'Engineering',
        costCenterCode: 'CC-ENG',
        defaultRoleId: ROLE_ID,
        defaultApproverRef: 'ROLE:DEPT_HEAD',
      });
      expect(createDepartment).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          defaultRoleId: ROLE_ID,
          defaultApproverRef: 'ROLE:DEPT_HEAD',
          actorUserId: USER_A,
        }),
      );

      await deptController.updateDepartment(TENANT_ID, mockUser, DEPT_A, {
        defaultRoleId: null,
        defaultApproverRef: null,
      });
      expect(updateDepartment).toHaveBeenCalledWith(
        TENANT_ID,
        DEPT_A,
        expect.objectContaining({
          defaultRoleId: null,
          defaultApproverRef: null,
          actorUserId: USER_A,
        }),
      );

      // Invalid UUID for defaultRoleId or >128 chars for defaultApproverRef rejected with 400
      expect(() =>
        deptController.createDepartment(TENANT_ID, mockUser, {
          deptName: 'Invalid Role Dept',
          defaultRoleId: 'not-a-uuid',
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        deptController.updateDepartment(TENANT_ID, mockUser, DEPT_A, {
          defaultApproverRef: 'X'.repeat(129),
        }),
      ).toThrow(BadRequestException);
    });

    it('honors multi-branch, multi-department (with includeSubDepts), and TEAM scopeBindings on GET /employees and GET /employees/export', async () => {
      const BRANCH_C = '22222222-2222-4222-8222-222222222223';
      const DEPT_C = '33333333-3333-4333-8333-333333333333';
      const listEmployeesPage = vi.fn().mockResolvedValue({
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25, total: 0 },
      });
      const exportEmployeesCsv = vi.fn().mockResolvedValue(`${UTF8_BOM}h\r\n`);
      const controller = new EmployeesController({
        listEmployeesPage,
        exportEmployeesCsv,
      } as unknown as CoreHrService);

      // 1) Multi-branch scopeBindings: omits branchId -> passes branchIds array; allows bound BRANCH_B; blocks BRANCH_C
      const multiBranchReq = {
        rbacContext: {
          effectiveScope: 'BRANCH' as const,
          actorUserId: USER_A,
          actorBranchId: BRANCH_A,
          scopeBindings: { branchIds: [BRANCH_A, BRANCH_B] },
        },
      };
      await controller.listEmployees(TENANT_ID, mockUser, multiBranchReq, {});
      expect(listEmployeesPage).toHaveBeenLastCalledWith(
        TENANT_ID,
        expect.objectContaining({
          branchIds: [BRANCH_A, BRANCH_B],
        }),
        expect.any(Object),
      );
      await controller.exportEmployees(
        TENANT_ID,
        mockUser,
        multiBranchReq,
        { branchId: BRANCH_B, format: 'csv' },
        createMockSpreadsheetResponse().res,
      );
      expect(exportEmployeesCsv).toHaveBeenLastCalledWith(
        TENANT_ID,
        expect.objectContaining({ branchId: BRANCH_B }),
        expect.any(Object),
      );
      expect(() =>
        controller.listEmployees(TENANT_ID, mockUser, multiBranchReq, {
          branchId: BRANCH_C,
        }),
      ).toThrow(ForbiddenException);

      // 2) Multi-department scopeBindings with includeSubDepts: forwards departmentIds + includeSubDepts; blocks DEPT_C
      const multiDeptReq = {
        rbacContext: {
          effectiveScope: 'DEPARTMENT' as const,
          actorUserId: USER_A,
          actorDepartmentId: DEPT_A,
          scopeBindings: {
            departmentIds: [DEPT_A, DEPT_B],
            includeSubDepts: true,
          },
        },
      };
      await controller.listEmployees(TENANT_ID, mockUser, multiDeptReq, {});
      expect(listEmployeesPage).toHaveBeenLastCalledWith(
        TENANT_ID,
        expect.objectContaining({
          departmentIds: [DEPT_A, DEPT_B],
          includeSubDepts: true,
        }),
        expect.any(Object),
      );
      await expect(
        controller.exportEmployees(
          TENANT_ID,
          mockUser,
          multiDeptReq,
          { departmentId: DEPT_C, format: 'csv' },
          createMockSpreadsheetResponse().res,
        ),
      ).rejects.toThrow(ForbiddenException);

      // 3) TEAM scope: forwards teamManagerEmployeeId
      const teamReq = {
        rbacContext: {
          effectiveScope: 'TEAM' as const,
          actorUserId: USER_A,
          actorEmployeeId: EMP_A,
          actorBranchId: BRANCH_A,
          actorDepartmentId: DEPT_A,
        },
      };
      await controller.listEmployees(TENANT_ID, mockUser, teamReq, {});
      expect(listEmployeesPage).toHaveBeenLastCalledWith(
        TENANT_ID,
        expect.objectContaining({
          teamManagerEmployeeId: EMP_A,
          branchId: BRANCH_A,
        }),
        expect.any(Object),
      );
    });
  });
});
