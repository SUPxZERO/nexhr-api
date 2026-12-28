import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
} from '../../../common/decorators';
import { CoreHrService } from '../services/core-hr.service';
import { ContractsController } from './contracts.controller';
import { resolveRbacContext, requireTenant, requireActorUser } from './core-hr-context.util';
import * as CoreHrDtos from './dto/core-hr.dto';
import { EmployeesController } from './employees.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const BRANCH_A = '22222222-2222-4222-8222-222222222221';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';
const DEPT_A = '33333333-3333-4333-8333-333333333331';
const DEPT_B = '33333333-3333-4333-8333-333333333332';
const EMP_A = '44444444-4444-4444-8444-444444444441';
const USER_A = '55555555-5555-4555-8555-555555555551';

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
        { includeSensitive: false },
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
});
