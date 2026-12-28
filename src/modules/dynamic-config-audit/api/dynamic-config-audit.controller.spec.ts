import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOW_AUTHENTICATED_KEY,
  REQUIRE_PERMISSION_KEY,
  type PermissionRequirement,
} from '../../../common/decorators';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import {
  createOpenApiConfig,
  normalizeOpenApi31Document,
} from '../../../openapi.config';
import { DynamicConfigAuditModule } from '../dynamic-config-audit.module';
import { DynamicConfigAuditService } from '../services/dynamic-config-audit.service';
import { JsonbZodCustomFieldsService } from '../services/sub-modules/jsonb-zod-custom-fields.service';
import { AuditLogsController } from './audit-logs.controller';
import * as dtoExports from './dto/dynamic-config-audit.dto';
import {
  ChainVerificationResponseDto,
  WormVerifyResponseDto,
  appendWormAuditSchema,
  customFieldValidationJsonSchema,
  registerCustomFieldSchema,
  validateCustomFieldPayloadSchema,
} from './dto/dynamic-config-audit.dto';
import { DynamicConfigAuditController } from './dynamic-config-audit.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const BRANCH_ID = '33333333-3333-4333-8333-333333333333';
const EMP_ID = '44444444-4444-4444-8444-444444444444';

describe('DynamicConfigAuditController & AuditLogsController (Layer 2 Contract & RBAC)', () => {
  it('deletes duplicate local ProblemDetailsDto, aliases WormVerifyResponseDto, and exports JsonbZodCustomFieldsService from DynamicConfigAuditModule', () => {
    expect('ProblemDetailsDto' in dtoExports).toBe(false);
    expect('ProblemDetailsErrorDto' in dtoExports).toBe(false);
    expect(WormVerifyResponseDto).toBe(ChainVerificationResponseDto);

    const moduleExports: unknown[] =
      Reflect.getMetadata('exports', DynamicConfigAuditModule) ?? [];
    expect(moduleExports).toContain(JsonbZodCustomFieldsService);
  });

  it('emits zero bare type:object nodes across all DynamicConfigAudit & AuditLogs OpenAPI 3.1 schemas and exposes entityType + headHash', async () => {
    const mockService = {
      listCustomFields: vi.fn(),
      registerCustomField: vi.fn(),
      updateCustomField: vi.fn(),
      validateCustomFieldPayload: vi.fn(),
      resolveWorkflowDag: vi.fn(),
      upsertWorkflowPolicy: vi.fn(),
      evaluateStageTransition: vi.fn(),
      listPendingApprovals: vi.fn(),
      decideApproval: vi.fn(),
      listSnapshots: vi.fn(),
      runSandboxAndSaveSnapshot: vi.fn(),
      freezeSnapshotById: vi.fn(),
      prepareRollbackSnapshot: vi.fn(),
      runReadOnlyReportQuery: vi.fn(),
      exportReportCsv: vi.fn(),
      listSavedViews: vi.fn(),
      createSavedView: vi.fn(),
      updateSavedView: vi.fn(),
      deleteSavedView: vi.fn(),
      listFeatureFlags: vi.fn(),
      upsertFeatureFlag: vi.fn(),
      getLayoutPreference: vi.fn(),
      upsertLayoutPreference: vi.fn(),
      listWormAuditLogs: vi.fn(),
      verifyTenantWormChain: vi.fn(),
      appendWormAuditEntry: vi.fn(),
    };

    @Module({
      controllers: [DynamicConfigAuditController, AuditLogsController],
      providers: [
        { provide: DynamicConfigAuditService, useValue: mockService },
      ],
    })
    class OpenApiContractSpecModule {}

    const app = await NestFactory.create(OpenApiContractSpecModule, {
      logger: false,
    });
    app.setGlobalPrefix('api/v1');
    await app.init();

    const rawDoc = SwaggerModule.createDocument(app, createOpenApiConfig(), {
      extraModels: [ProblemDetailsDto],
    });
    const doc = normalizeOpenApi31Document(rawDoc);
    await app.close();

    const schemas = (doc.components?.schemas ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(schemas).length).toBeGreaterThan(15);

    const bareObjectViolations: string[] = [];
    const inspectNode = (node: unknown, path: string): void => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      const rec = node as Record<string, unknown>;
      const t = rec.type;
      const isObjectType =
        t === 'object' || (Array.isArray(t) && t.includes('object'));

      if (
        isObjectType &&
        !rec.properties &&
        rec.additionalProperties === undefined &&
        !rec.$ref &&
        !rec.allOf &&
        !rec.anyOf &&
        !rec.oneOf
      ) {
        bareObjectViolations.push(path);
      }

      for (const [k, v] of Object.entries(rec)) {
        if (Array.isArray(v)) {
          v.forEach((item, idx) => inspectNode(item, `${path}.${k}[${idx}]`));
        } else if (v && typeof v === 'object') {
          inspectNode(v, `${path}.${k}`);
        }
      }
    };

    for (const [schemaName, schemaObj] of Object.entries(schemas)) {
      inspectNode(schemaObj, schemaName);
    }

    expect(bareObjectViolations).toEqual([]);

    const ruleSnapProps =
      (schemas.RuleSnapshotResponseDto?.properties as Record<
        string,
        unknown
      >) ?? {};
    expect(ruleSnapProps.entityType).toEqual(
      expect.objectContaining({ type: 'string' }),
    );

    const verifyProps =
      (schemas.ChainVerificationResponseDto?.properties as Record<
        string,
        unknown
      >) ?? {};
    expect(verifyProps.headHash).toBeDefined();
  });

  it('standardizes controller @RequirePermission decorators 1:1 with permissions.catalog.ts', () => {
    const reflector = new Reflector();
    const getPerm = (
      proto: object,
      method: string,
    ): PermissionRequirement | undefined => {
      const handler = (proto as Record<string, unknown>)[method] as (
        ...args: unknown[]
      ) => unknown;
      return reflector.get<PermissionRequirement>(
        REQUIRE_PERMISSION_KEY,
        handler,
      );
    };

    const cfgProto = DynamicConfigAuditController.prototype;
    expect(getPerm(cfgProto, 'listCustomFields')?.target).toBe(
      'config:custom-fields:read',
    );
    expect(getPerm(cfgProto, 'registerCustomField')?.target).toBe(
      'config:custom-fields:write',
    );
    expect(getPerm(cfgProto, 'updateCustomField')?.target).toBe(
      'config:custom-fields:write',
    );
    expect(getPerm(cfgProto, 'validateCustomFieldPayload')?.target).toBe(
      'config:custom-fields:read',
    );
    expect(getPerm(cfgProto, 'getWorkflowDag')?.target).toBe('config:read');
    expect(getPerm(cfgProto, 'upsertWorkflowPolicy')?.target).toBe(
      'config:write',
    );
    expect(getPerm(cfgProto, 'evaluateWorkflow')?.target).toBe(
      'approvals:decide',
    );
    expect(getPerm(cfgProto, 'listPendingApprovals')?.target).toBe(
      'approvals:read',
    );
    expect(getPerm(cfgProto, 'decideApproval')?.target).toBe(
      'approvals:decide',
    );
    expect(getPerm(cfgProto, 'listSnapshots')?.target).toBe(
      'config:snapshots:read',
    );
    expect(getPerm(cfgProto, 'runSandbox')?.target).toBe(
      'config:snapshots:write',
    );
    expect(getPerm(cfgProto, 'freezeSnapshot')).toEqual({
      target: 'config:snapshots:freeze',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(getPerm(cfgProto, 'prepareRollback')?.target).toBe(
      'config:snapshots:write',
    );
    expect(getPerm(cfgProto, 'runReportQuery')?.target).toBe('reports:read');
    expect(getPerm(cfgProto, 'exportReportCsv')?.target).toBe('reports:read');
    expect(getPerm(cfgProto, 'upsertFeatureFlag')?.target).toBe('config:write');

    const isAllowAuth = (proto: object, method: string): boolean => {
      const handler = (proto as Record<string, unknown>)[method] as (
        ...args: unknown[]
      ) => unknown;
      return Boolean(reflector.get<boolean>(ALLOW_AUTHENTICATED_KEY, handler));
    };
    expect(isAllowAuth(cfgProto, 'listSavedViews')).toBe(true);
    expect(isAllowAuth(cfgProto, 'createSavedView')).toBe(true);
    expect(isAllowAuth(cfgProto, 'updateSavedView')).toBe(true);
    expect(isAllowAuth(cfgProto, 'deleteSavedView')).toBe(true);
    expect(isAllowAuth(cfgProto, 'listFeatureFlags')).toBe(true);
    expect(isAllowAuth(cfgProto, 'getLayoutPreference')).toBe(true);
    expect(isAllowAuth(cfgProto, 'upsertLayoutPreference')).toBe(true);

    const auditProto = AuditLogsController.prototype;
    expect(getPerm(auditProto, 'listAuditLogs')?.target).toBe(
      'audit:worm:read',
    );
    expect(getPerm(auditProto, 'verifyWormChain')?.target).toBe(
      'audit:worm:read',
    );
    expect(getPerm(auditProto, 'appendWormAudit')?.target).toBe(
      'audit:worm:write',
    );
  });

  it('enforces .strict() on customFieldValidationJsonSchema and aliases maxLength->max / minLength->min cleanly', () => {
    expect(
      customFieldValidationJsonSchema.parse({ minLength: 2, maxLength: 64 }),
    ).toEqual({
      min: 2,
      max: 64,
    });

    const regParsed = registerCustomFieldSchema.parse({
      entityType: 'employees',
      fieldKey: 'shirt_size',
      labelEn: 'Shirt Size',
      labelKh: 'ទំហំអាវ',
      dataType: 'STRING',
      sensitivity: 'Basic',
      validationJson: { maxLength: 64 },
    });
    expect(regParsed.validationJson).toEqual({ max: 64 });

    expect(
      customFieldValidationJsonSchema.safeParse({ unknownKey: 123 }).success,
    ).toBe(false);
    expect(
      customFieldValidationJsonSchema.safeParse({ max: 10, maxLength: 64 })
        .success,
    ).toBe(false);

    const validatedPayload = validateCustomFieldPayloadSchema.parse({
      definitions: [
        {
          fieldDefId: '88888888-8888-4888-8888-888888888888',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'badge_code',
          labelEn: 'Badge Code',
          labelKh: 'កូដកាត',
          dataType: 'STRING',
          validationJson: { required: true, maxLength: 16 },
          sensitivity: 'Basic',
          version: 1,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      payload: { badge_code: 'HR-001' },
      cacheKey: 'poisoned-key',
    });
    expect('cacheKey' in validatedPayload).toBe(false);
    expect('tenantId' in validatedPayload.definitions[0]).toBe(false);
    expect(validatedPayload.definitions[0].validationJson).toEqual({
      required: true,
      max: 16,
    });

    const wormDto = appendWormAuditSchema.parse({
      actorKind: 'SYSTEM',
      action: 'MANUAL_NOTE',
      entityType: 'config',
      beforeAfterJson: { ok: true },
    });
    expect('actorKind' in wormDto).toBe(false);
  });

  it('rejects prototype-pollution keys in JSON payloads and invalid branchId query params', () => {
    const protoPayload = JSON.parse('{"__proto__":{"admin":true}}');
    expect(dtoExports.safeJsonRecordSchema.safeParse(protoPayload).success).toBe(
      false,
    );
    const nestedCtor = JSON.parse('{"a":{"constructor":{"prototype":{}}}}');
    expect(dtoExports.safeJsonRecordSchema.safeParse(nestedCtor).success).toBe(
      false,
    );
    expect(
      dtoExports.safeJsonRecordSchema.safeParse({ ok: true, count: 1 }).success,
    ).toBe(true);

    const controller = new DynamicConfigAuditController({
      listFeatureFlags: vi.fn(),
    } as unknown as DynamicConfigAuditService);
    expect(() =>
      controller.listFeatureFlags(TENANT_ID, 'not-a-uuid'),
    ).toThrow(/valid UUID/);
  });

  it('forwards caller RbacContext effectiveScope into service.runReadOnlyReportQuery', async () => {
    const runReadOnlyReportQuery = vi.fn().mockResolvedValue({
      entity: 'employees',
      rows: [],
      limit: 25,
      offset: 0,
      returnedCount: 0,
    });
    const controller = new DynamicConfigAuditController({
      runReadOnlyReportQuery,
    } as unknown as DynamicConfigAuditService);

    await controller.runReportQuery(
      TENANT_ID,
      {
        userId: USER_ID,
        email: 'manager@jl-enterprise.kh',
        tenantId: TENANT_ID,
        roleKeys: ['BRANCH_MANAGER'],
        tokenVersion: 1,
        sessionId: 'sess-1',
      },
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorUserId: USER_ID,
          actorEmployeeId: EMP_ID,
          actorBranchId: BRANCH_ID,
          actorDepartmentId: null,
        },
      },
      {
        entity: 'employees',
        selectFields: ['employeeId', 'fullNameEn'],
        limit: 25,
        offset: 0,
      },
    );

    expect(runReadOnlyReportQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        entity: 'employees',
        scopeContext: {
          effectiveScope: 'BRANCH',
          actorUserId: USER_ID,
          actorEmployeeId: EMP_ID,
          actorBranchId: BRANCH_ID,
          actorDepartmentId: null,
        },
      }),
    );
  });
});
