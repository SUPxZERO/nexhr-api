import 'reflect-metadata';
import { BadRequestException, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOW_AUTHENTICATED_KEY,
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
} from '../../../common/decorators';
import {
  BulkItemStatus,
  MAX_BULK_ITEMS,
} from '../../../common/dto/bulk-action.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe } from '../../../common/utils/uuid.util';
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
  AppendWormAuditDto,
  BulkApprovalDecisionEnum,
  BulkDecideApprovalsDto,
  ChainVerificationResponseDto,
  CreateSavedFilterViewDto,
  DecideApprovalDto,
  ExportReportRequestDto,
  RegisterCustomFieldDto,
  WormVerifyResponseDto,
  appendWormAuditSchema,
  bulkDecideApprovalsSchema,
  createSavedFilterViewSchema,
  customFieldValidationJsonSchema,
  decideApprovalSchema,
  evaluateWorkflowSchema,
  exportCustomFieldsQuerySchema,
  exportReportQuerySchema,
  exportSnapshotQuerySchema,
  exportWormAuditLogsQuerySchema,
  listCustomFieldsQuerySchema,
  listFilterSortQuerySchema,
  listSnapshotsQuerySchema,
  listWormAuditLogsQuerySchema,
  prepareRollbackSchema,
  readOnlyReportQuerySchema,
  registerCustomFieldSchema,
  runSandboxDraftSchema,
  updateCustomFieldSchema,
  updateSavedFilterViewSchema,
  upsertFeatureFlagSchema,
  upsertRoleLayoutPreferenceSchema,
  upsertWorkflowPolicySchema,
  validateCustomFieldPayloadSchema,
} from './dto/dynamic-config-audit.dto';
import { DynamicConfigAuditController } from './dynamic-config-audit.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const BRANCH_ID = '33333333-3333-4333-8333-333333333333';
const EMP_ID = '44444444-4444-4444-8444-444444444444';
const WORKFLOW_ID = '55555555-5555-4555-8555-555555555555';
const SNAPSHOT_ID = '66666666-6666-4666-8666-666666666666';

function makeAuthUser(roleKeys: string[] = ['BRANCH_MANAGER']): AuthenticatedUser {
  return {
    userId: USER_ID,
    email: 'manager@jl-enterprise.kh',
    tenantId: TENANT_ID,
    roleKeys,
    tokenVersion: 1,
    sessionId: 'sess-1',
  };
}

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
      exportCustomFields: vi.fn(),
      exportCustomFieldsCsv: vi.fn(),
      registerCustomField: vi.fn(),
      updateCustomField: vi.fn(),
      validateCustomFieldPayload: vi.fn(),
      resolveWorkflowDag: vi.fn(),
      upsertWorkflowPolicy: vi.fn(),
      evaluateStageTransition: vi.fn(),
      listPendingApprovals: vi.fn(),
      decideApproval: vi.fn(),
      bulkDecideApprovals: vi.fn(),
      listSnapshots: vi.fn(),
      exportSnapshot: vi.fn(),
      exportSnapshotCsv: vi.fn(),
      runSandboxAndSaveSnapshot: vi.fn(),
      freezeSnapshotById: vi.fn(),
      prepareRollbackSnapshot: vi.fn(),
      runReadOnlyReportQuery: vi.fn(),
      exportReport: vi.fn(),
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
      exportWormAuditLogs: vi.fn(),
      exportWormAuditLogsCsv: vi.fn(),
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

    // Verify all Wave 7 + Wave 11 routes, dual xlsx/csv content maps, and format query params in OpenAPI
    const paths = (doc.paths ?? {}) as Record<
      string,
      Record<
        string,
        {
          operationId?: string;
          parameters?: Array<{ name: string; in: string; schema?: Record<string, unknown> }>;
          responses?: Record<
            string,
            {
              headers?: Record<string, unknown>;
              content?: Record<string, { schema?: Record<string, unknown> }>;
            }
          >;
        }
      >
    >;
    expect(paths['/api/v1/audit-logs/export']?.get?.operationId).toBe(
      'AuditLogsController_exportAuditLogs',
    );
    expect(paths['/api/v1/config/custom-fields/export']?.get?.operationId).toBe(
      'DynamicConfigAuditController_exportCustomFields',
    );
    expect(paths['/api/v1/config/snapshots/{id}/export']?.get?.operationId).toBe(
      'DynamicConfigAuditController_exportSnapshot',
    );
    expect(paths['/api/v1/config/reports/export']?.post?.operationId).toBe(
      'DynamicConfigAuditController_exportReportCsv',
    );
    expect(paths['/api/v1/config/approvals/bulk-decide']?.post?.operationId).toBe(
      'DynamicConfigAuditController_bulkDecideApprovals',
    );
    expect(schemas.BulkDecideApprovalsDto).toBeDefined();
    expect(schemas.BulkActionResponseDto).toBeDefined();
    expect(schemas.ExportReportRequestDto).toBeDefined();

    for (const exportPath of [
      '/api/v1/audit-logs/export',
      '/api/v1/config/custom-fields/export',
      '/api/v1/config/snapshots/{id}/export',
    ]) {
      const op = paths[exportPath]?.get;
      const formatParams = (op?.parameters ?? []).filter(
        (p) => p.name === 'format' && p.in === 'query',
      );
      expect(formatParams).toHaveLength(1);
      expect(formatParams[0]?.schema?.enum).toEqual(['xlsx', 'csv']);

      const okContent = op?.responses?.['200']?.content ?? {};
      expect(okContent[XLSX_MIME_TYPE]?.schema).toEqual({
        type: 'string',
        format: 'binary',
      });
      expect(okContent[CSV_MIME_TYPE]?.schema).toEqual({
        type: 'string',
      });
    }

    expect(
      paths['/api/v1/audit-logs/export']?.get?.responses?.['200']?.headers?.[
        'X-WORM-Chain-Head'
      ],
    ).toBeDefined();
    expect(
      paths['/api/v1/config/snapshots/{id}/export']?.get?.responses?.['200']
        ?.headers?.['X-Snapshot-Frozen-Hash'],
    ).toBeDefined();

    const reportExportRespProps =
      (schemas.ReportCsvExportResponseDto?.properties as Record<
        string,
        unknown
      >) ?? {};
    expect(reportExportRespProps.format).toBeDefined();
    expect(reportExportRespProps.contentEncoding).toBeDefined();
    expect(reportExportRespProps.contentBase64).toBeDefined();
    expect(reportExportRespProps.csv).toBeDefined();
  });

  it('registers all static routes before parameterized :id/:actionKey routes on DynamicConfigAuditController', () => {
    const methodNames = Object.getOwnPropertyNames(
      DynamicConfigAuditController.prototype,
    );
    expect(methodNames.indexOf('exportCustomFields')).toBeLessThan(
      methodNames.indexOf('updateCustomField'),
    );
    expect(methodNames.indexOf('validateCustomFieldPayload')).toBeLessThan(
      methodNames.indexOf('updateCustomField'),
    );
    expect(methodNames.indexOf('evaluateWorkflow')).toBeLessThan(
      methodNames.indexOf('getWorkflowDag'),
    );
    expect(methodNames.indexOf('bulkDecideApprovals')).toBeLessThan(
      methodNames.indexOf('decideApproval'),
    );
    expect(methodNames.indexOf('prepareRollback')).toBeLessThan(
      methodNames.indexOf('exportSnapshot'),
    );
    expect(methodNames.indexOf('prepareRollback')).toBeLessThan(
      methodNames.indexOf('freezeSnapshot'),
    );
  });

  it('standardizes controller @RequirePermission decorators 1:1 with permissions.catalog.ts (including DCA-04 Sensitive verify and all 4 new routes)', () => {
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
    expect(getPerm(cfgProto, 'exportCustomFields')?.target).toBe(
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
    expect(getPerm(cfgProto, 'evaluateWorkflow')).toEqual({
      target: 'approvals:decide',
      scope: 'BRANCH',
    });
    expect(getPerm(cfgProto, 'listPendingApprovals')).toEqual({
      target: 'approvals:read',
      scope: 'BRANCH',
    });
    expect(getPerm(cfgProto, 'bulkDecideApprovals')).toEqual({
      target: 'approvals:decide',
      scope: 'BRANCH',
    });
    expect(getPerm(cfgProto, 'decideApproval')).toEqual({
      target: 'approvals:decide',
      scope: 'BRANCH',
    });
    expect(getPerm(cfgProto, 'listSnapshots')?.target).toBe(
      'config:snapshots:read',
    );
    expect(getPerm(cfgProto, 'exportSnapshot')?.target).toBe(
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
    expect(getPerm(cfgProto, 'prepareRollback')).toEqual({
      target: 'config:snapshots:rollback',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(getPerm(cfgProto, 'upsertWorkflowPolicy')).toEqual({
      target: 'config:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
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
    expect(getPerm(auditProto, 'listAuditLogs')).toEqual({
      target: 'audit:worm:read',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(getPerm(auditProto, 'exportAuditLogs')).toEqual({
      target: 'audit:worm:read',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(getPerm(auditProto, 'verifyWormChain')).toEqual({
      target: 'audit:worm:read',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(getPerm(auditProto, 'appendWormAudit')).toEqual({
      target: 'audit:worm:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
  });

  it('enforces .strict() on ALL exported Zod schemas (DCA-03) and aliases maxLength->max / minLength->min cleanly', () => {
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

    // DCA-03: unknown keys fail closed (400) instead of silently stripping
    expect(
      validateCustomFieldPayloadSchema.safeParse({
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
      }).success,
    ).toBe(false);

    expect(
      validateCustomFieldPayloadSchema.safeParse({
        definitions: [],
        payload: {},
        cacheKey: 'poisoned-key',
      }).success,
    ).toBe(false);

    const cleanValidated = validateCustomFieldPayloadSchema.parse({
      definitions: [
        {
          fieldDefId: '88888888-8888-4888-8888-888888888888',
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
    });
    expect(cleanValidated.definitions[0].validationJson).toEqual({
      required: true,
      max: 16,
    });

    // Reject spoofed actorKind or any extra keys across all schemas
    expect(
      appendWormAuditSchema.safeParse({
        actorKind: 'SYSTEM',
        action: 'MANUAL_NOTE',
        entityType: 'config',
        beforeAfterJson: { ok: true },
      }).success,
    ).toBe(false);

    expect(
      registerCustomFieldSchema.safeParse({
        entityType: 'employees',
        fieldKey: 'shirt_size',
        labelEn: 'Shirt Size',
        labelKh: 'ទំហំអាវ',
        dataType: 'STRING',
        sensitivity: 'Basic',
        extraField: true,
      }).success,
    ).toBe(false);

    expect(
      updateCustomFieldSchema.safeParse({ labelEn: 'Ok', extra: 1 }).success,
    ).toBe(false);

    expect(
      upsertWorkflowPolicySchema.safeParse({
        requireApproval: true,
        stages: [
          {
            stageOrder: 1,
            mode: 'SEQ',
            quorum: 1,
            approverType: 'ROLE',
            approverRef: 'OWNER',
            extraStageKey: 1,
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      evaluateWorkflowSchema.safeParse({
        actionKey: 'LEAVE_APPROVAL',
        requesterId: USER_ID,
        currentStageOrder: 1,
        currentState: 'PENDING',
        decision: 'APPROVE',
        expectedTargetVersion: 1,
        actualTargetVersion: 1,
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      decideApprovalSchema.safeParse({
        decision: 'APPROVE',
        actualTargetVersion: 1,
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      bulkDecideApprovalsSchema.safeParse({
        ids: [WORKFLOW_ID],
        decision: 'APPROVE',
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      bulkDecideApprovalsSchema.safeParse({
        ids: [WORKFLOW_ID.toLowerCase(), WORKFLOW_ID.toUpperCase()],
        decision: 'APPROVE',
      }).success,
    ).toBe(false);

    expect(
      runSandboxDraftSchema.safeParse({
        moduleKey: 'PAYROLL',
        entityType: 'payroll_rule',
        versionTag: 'v1',
        baseVersion: 1,
        currentPayload: {},
        proposedPayload: {},
        summaryEn: 'A',
        summaryKh: 'B',
        validFrom: '2026-01-01T00:00:00Z',
        isStatutoryOverride: false,
        extra: 1,
      }).success,
    ).toBe(false);

    expect(
      prepareRollbackSchema.safeParse({
        moduleKey: 'PAYROLL',
        entityType: 'payroll_rule',
        targetSnapshotId: SNAPSHOT_ID,
        newVersionTag: 'v2',
        baseVersion: 1,
        currentPayload: {},
        rollbackTargetPayload: {},
        summaryEn: 'A',
        summaryKh: 'B',
        validFrom: '2026-01-01T00:00:00Z',
        extra: 1,
      }).success,
    ).toBe(false);

    expect(
      listWormAuditLogsQuerySchema.safeParse({ q: 'ok', unknownParam: '1' })
        .success,
    ).toBe(false);
    expect(
      exportWormAuditLogsQuerySchema.safeParse({ action: 'X', limit: '50' })
        .success,
    ).toBe(false);
    expect(
      exportWormAuditLogsQuerySchema.parse({ action: 'X', format: ' XLSX ' })
        .format,
    ).toBe('xlsx');
    expect(
      exportWormAuditLogsQuerySchema.safeParse({ format: 'pdf' }).success,
    ).toBe(false);
    expect(
      listFilterSortQuerySchema.safeParse({ q: 'ok', evil: '1' }).success,
    ).toBe(false);
    expect(
      listCustomFieldsQuerySchema.safeParse({
        entityType: 'employees',
        evil: '1',
      }).success,
    ).toBe(false);
    expect(
      exportCustomFieldsQuerySchema.safeParse({
        entityType: 'employees',
        limit: '10',
      }).success,
    ).toBe(false);
    expect(
      exportCustomFieldsQuerySchema.parse({ format: 'CSV' }).format,
    ).toBe('csv');
    expect(
      exportCustomFieldsQuerySchema.safeParse({ format: 'xlsm' }).success,
    ).toBe(false);
    expect(
      exportSnapshotQuerySchema.parse({ format: 'xlsx' }).format,
    ).toBe('xlsx');
    expect(
      exportSnapshotQuerySchema.safeParse({ format: 'xls' }).success,
    ).toBe(false);
    expect(
      exportSnapshotQuerySchema.safeParse({ extra: '1' }).success,
    ).toBe(false);
    expect(
      listSnapshotsQuerySchema.safeParse({ moduleKey: 'PAYROLL', evil: '1' })
        .success,
    ).toBe(false);
    expect(
      createSavedFilterViewSchema.safeParse({
        entityKey: 'employees',
        nameEn: 'A',
        nameKh: 'B',
        queryJson: {},
        evil: true,
      }).success,
    ).toBe(false);
    expect(
      updateSavedFilterViewSchema.safeParse({ nameEn: 'A', evil: true })
        .success,
    ).toBe(false);
    expect(
      upsertFeatureFlagSchema.safeParse({ enabled: true, evil: true }).success,
    ).toBe(false);
    expect(
      upsertRoleLayoutPreferenceSchema.safeParse({
        layoutJson: {},
        evil: true,
      }).success,
    ).toBe(false);
    expect(
      readOnlyReportQuerySchema.safeParse({
        entity: 'employees',
        selectFields: ['employeeId'],
        orderBy: { field: 'createdAt', direction: 'desc', extra: 1 },
      }).success,
    ).toBe(false);
    expect(
      readOnlyReportQuerySchema.safeParse({
        entity: 'employees',
        selectFields: ['employeeId'],
        format: 'xlsx',
      }).success,
    ).toBe(false);
    expect(
      exportReportQuerySchema.parse({
        entity: 'employees',
        selectFields: ['employeeId'],
        format: ' CSV ',
      }).format,
    ).toBe('csv');
    expect(
      exportReportQuerySchema.safeParse({
        entity: 'employees',
        selectFields: ['employeeId'],
        format: 'pdf',
      }).success,
    ).toBe(false);
    expect(
      exportReportQuerySchema.safeParse({
        entity: 'employees',
        selectFields: ['employeeId'],
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('passes typed DTOs through global ValidationPipe(whitelist + forbidNonWhitelisted) and rejects unknown fields (DCA-03)', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });

    const validReg = await pipe.transform(
      {
        entityType: 'employees',
        fieldKey: 'shirt_size',
        labelEn: 'Shirt Size',
        labelKh: 'ទំហំអាវ',
        dataType: 'STRING',
        sensitivity: 'Basic',
        validationJson: { required: true, maxLength: 32 },
      },
      { type: 'body', metatype: RegisterCustomFieldDto },
    );
    expect(validReg).toBeInstanceOf(RegisterCustomFieldDto);

    await expect(
      pipe.transform(
        {
          ids: [WORKFLOW_ID],
          decision: BulkApprovalDecisionEnum.APPROVE,
          injectedField: 'evil',
        },
        { type: 'body', metatype: BulkDecideApprovalsDto },
      ),
    ).rejects.toThrow(BadRequestException);

    const validBulk = await pipe.transform(
      {
        ids: [WORKFLOW_ID],
        decision: BulkApprovalDecisionEnum.REJECT,
        comment: 'Missing docs',
      },
      { type: 'body', metatype: BulkDecideApprovalsDto },
    );
    expect(validBulk).toBeInstanceOf(BulkDecideApprovalsDto);

    const validAudit = await pipe.transform(
      {
        action: 'MANUAL_NOTE',
        entityType: 'config',
        beforeAfterJson: { a: 1 },
      },
      { type: 'body', metatype: AppendWormAuditDto },
    );
    expect(validAudit).toBeInstanceOf(AppendWormAuditDto);

    const validView = await pipe.transform(
      {
        entityKey: 'employees',
        nameEn: 'My view',
        nameKh: 'ទិដ្ឋភាព',
        queryJson: { status: 'ACTIVE' },
        columnsJson: ['employeeCode', 'fullNameEn'],
      },
      { type: 'body', metatype: CreateSavedFilterViewDto },
    );
    expect(validView).toBeInstanceOf(CreateSavedFilterViewDto);

    const validDecide = await pipe.transform(
      { decision: 'APPROVE', actualTargetVersion: 1 },
      { type: 'body', metatype: DecideApprovalDto },
    );
    expect(validDecide).toBeInstanceOf(DecideApprovalDto);

    const validReportExport = await pipe.transform(
      {
        entity: 'employees',
        selectFields: ['employeeId'],
        format: ' XLSX ',
      },
      { type: 'body', metatype: ExportReportRequestDto },
    );
    expect(validReportExport).toBeInstanceOf(ExportReportRequestDto);
    expect((validReportExport as ExportReportRequestDto).format).toBe('xlsx');

    await expect(
      pipe.transform(
        {
          entity: 'employees',
          selectFields: ['employeeId'],
          format: 'pdf',
        },
        { type: 'body', metatype: ExportReportRequestDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        {
          entity: 'employees',
          selectFields: ['employeeId'],
          injectedKey: true,
        },
        { type: 'body', metatype: ExportReportRequestDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects prototype-pollution keys in JSON payloads and enforces StrictUuidPipe on :id/:viewId/branchId params (DCA-03)', () => {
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

    const uuidPipe = new StrictUuidPipe('id');
    expect(() => uuidPipe.transform('not-a-uuid')).toThrow(BadRequestException);
    expect(uuidPipe.transform(WORKFLOW_ID)).toBe(WORKFLOW_ID);

    const controller = new DynamicConfigAuditController({
      listFeatureFlags: vi.fn(),
      updateCustomField: vi.fn(),
      decideApproval: vi.fn(),
      exportSnapshotCsv: vi.fn(),
      freezeSnapshotById: vi.fn(),
      updateSavedView: vi.fn(),
      deleteSavedView: vi.fn(),
    } as unknown as DynamicConfigAuditService);

    expect(() =>
      controller.listFeatureFlags(TENANT_ID, 'not-a-uuid'),
    ).toThrow(BadRequestException);
    expect(() =>
      controller.updateCustomField(TENANT_ID, 'bad-id', {}),
    ).toThrow(BadRequestException);
    expect(() =>
      controller.freezeSnapshot(TENANT_ID, makeAuthUser(['OWNER']), 'bad-id'),
    ).toThrow(BadRequestException);
    expect(() =>
      controller.deleteSavedView(TENANT_ID, makeAuthUser(), 'bad-view-id'),
    ).toThrow(BadRequestException);
  });

  it('forwards caller RbacContext into listPendingApprovals, decideApproval, bulkDecideApprovals, evaluateWorkflow, and runReadOnlyReportQuery (DCA-01)', async () => {
    const listPendingApprovals = vi.fn().mockResolvedValue([]);
    const decideApproval = vi.fn().mockResolvedValue({ ok: true });
    const bulkDecideApprovals = vi.fn().mockResolvedValue({
      total: 1,
      succeeded: 1,
      failed: 0,
      results: [
        {
          id: WORKFLOW_ID,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        },
      ],
    });
    const evaluateStageTransition = vi.fn().mockResolvedValue({ allowed: true });
    const runReadOnlyReportQuery = vi.fn().mockResolvedValue({
      entity: 'employees',
      rows: [],
      limit: 25,
      offset: 0,
      returnedCount: 0,
    });
    const controller = new DynamicConfigAuditController({
      listPendingApprovals,
      decideApproval,
      bulkDecideApprovals,
      evaluateStageTransition,
      runReadOnlyReportQuery,
    } as unknown as DynamicConfigAuditService);

    const user = makeAuthUser(['BRANCH_MANAGER']);
    const req = {
      rbacContext: {
        effectiveScope: 'BRANCH' as const,
        actorUserId: USER_ID,
        actorEmployeeId: EMP_ID,
        actorBranchId: BRANCH_ID,
        actorDepartmentId: null,
      },
    };

    await controller.listPendingApprovals(TENANT_ID, user, req, {});
    expect(listPendingApprovals).toHaveBeenCalledWith(
      TENANT_ID,
      {},
      req.rbacContext,
    );

    await controller.decideApproval(TENANT_ID, user, req, WORKFLOW_ID, {
      decision: 'APPROVE',
      actualTargetVersion: 1,
    });
    expect(decideApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: USER_ID,
        scopeContext: req.rbacContext,
      }),
    );

    const bulkRes = await controller.bulkDecideApprovals(TENANT_ID, user, req, {
      ids: [WORKFLOW_ID],
      decision: BulkApprovalDecisionEnum.APPROVE,
      comment: 'Batch ok',
    });
    expect(bulkRes.succeeded).toBe(1);
    expect(bulkDecideApprovals).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        actorUserId: USER_ID,
        ids: [WORKFLOW_ID],
        decision: 'APPROVE',
        comment: 'Batch ok',
        scopeContext: req.rbacContext,
      }),
    );

    await controller.evaluateWorkflow(TENANT_ID, user, req, {
      actionKey: 'LEAVE_APPROVAL',
      requesterId: EMP_ID,
      currentStageOrder: 1,
      currentState: 'PENDING',
      decision: 'APPROVE',
      expectedTargetVersion: 1,
      actualTargetVersion: 1,
    });
    expect(evaluateStageTransition).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        actorUserId: USER_ID,
        scopeContext: req.rbacContext,
      }),
    );

    // Fails closed to SELF when req.rbacContext is omitted
    await controller.listPendingApprovals(TENANT_ID, user, undefined, {});
    expect(listPendingApprovals).toHaveBeenLastCalledWith(
      TENANT_ID,
      {},
      expect.objectContaining({
        effectiveScope: 'SELF',
        actorUserId: USER_ID,
        actorBranchId: null,
      }),
    );

    await controller.runReportQuery(TENANT_ID, user, req, {
      entity: 'employees',
      selectFields: ['employeeId', 'fullNameEn'],
      limit: 25,
      offset: 0,
    });

    expect(runReadOnlyReportQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        entity: 'employees',
        scopeContext: req.rbacContext,
      }),
    );
  });

  it('serves executive .xlsx by default (PK\\x03\\x04) and ?format=csv fallback with security & digest headers across all 4 export endpoints', async () => {
    const chainHead = 'f'.repeat(64);
    const frozenHash = 'a'.repeat(64);
    const fakeXlsx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);

    const makeMockRes = () => {
      const headers: Record<string, string> = {};
      let sentBody: Buffer | string | undefined;
      const res: SpreadsheetHttpResponseLike = {
        setHeader: (k: string, v: string) => {
          headers[k] = v;
        },
        send: (body: Buffer | string) => {
          sentBody = body;
        },
      };
      return { res, headers, getSent: () => sentBody };
    };

    const mockService = {
      exportWormAuditLogs: vi.fn().mockImplementation(async (_q, format: 'xlsx' | 'csv') =>
        format === 'xlsx'
          ? {
              format: 'xlsx',
              filenameBase: 'nexhr-worm-audit-logs',
              filename: 'nexhr-worm-audit-logs.xlsx',
              mimeType: XLSX_MIME_TYPE,
              rowCount: 1,
              chainHeadHash: chainHead,
              xlsxBuffer: fakeXlsx,
            }
          : {
              format: 'csv',
              filenameBase: 'nexhr-worm-audit-logs',
              filename: 'nexhr-worm-audit-logs.csv',
              mimeType: CSV_MIME_TYPE,
              rowCount: 1,
              chainHeadHash: chainHead,
              csv: `${UTF8_BOM}tenantSeq,action\r\n1,SNAPSHOT_FROZEN`,
            },
      ),
      exportCustomFields: vi
        .fn()
        .mockImplementation(async (_t, _e, _o, format: 'xlsx' | 'csv') =>
          format === 'xlsx'
            ? {
                format: 'xlsx',
                filenameBase: 'nexhr-custom-fields',
                filename: 'nexhr-custom-fields.xlsx',
                mimeType: XLSX_MIME_TYPE,
                rowCount: 1,
                xlsxBuffer: fakeXlsx,
              }
            : {
                format: 'csv',
                filenameBase: 'nexhr-custom-fields',
                filename: 'nexhr-custom-fields.csv',
                mimeType: CSV_MIME_TYPE,
                rowCount: 1,
                csv: `${UTF8_BOM}fieldDefId,fieldKey\r\nf1,shirt_size`,
              },
        ),
      exportSnapshot: vi
        .fn()
        .mockImplementation(async (_t, _id, format: 'xlsx' | 'csv') =>
          format === 'xlsx'
            ? {
                format: 'xlsx',
                filenameBase: 'nexhr-snapshot-payroll-v2',
                filename: 'nexhr-snapshot-payroll-v2.xlsx',
                mimeType: XLSX_MIME_TYPE,
                frozenHash,
                rowCount: 2,
                xlsxBuffer: fakeXlsx,
              }
            : {
                format: 'csv',
                filenameBase: 'nexhr-snapshot-payroll-v2',
                filename: 'nexhr-snapshot-payroll-v2.csv',
                mimeType: CSV_MIME_TYPE,
                frozenHash,
                rowCount: 2,
                csv: `${UTF8_BOM}snapshotId,entryKey,entryValue\r\n${SNAPSHOT_ID},otRate,1.5`,
              },
        ),
      exportReport: vi.fn().mockImplementation(async (_input, format: 'xlsx' | 'csv') =>
        format === 'xlsx'
          ? {
              filename: 'employees_export_20261229.xlsx',
              mimeType: XLSX_MIME_TYPE,
              format: 'xlsx',
              contentEncoding: 'base64',
              rowCount: 1,
              csv: '',
              contentBase64: fakeXlsx.toString('base64'),
            }
          : {
              filename: 'employees_export_20261229.csv',
              mimeType: CSV_MIME_TYPE,
              format: 'csv',
              contentEncoding: 'utf-8',
              rowCount: 1,
              csv: `${UTF8_BOM}employeeCode\r\nEMP-001`,
            },
      ),
    };

    // 1. GET /audit-logs/export — default xlsx + ?format=csv
    const auditController = new AuditLogsController(
      mockService as unknown as DynamicConfigAuditService,
    );
    const auditXlsxRes = makeMockRes();
    await auditController.exportAuditLogs(
      TENANT_ID,
      undefined,
      { action: 'SNAPSHOT_FROZEN', entityType: 'PAYROLL' },
      auditXlsxRes.res,
    );
    const auditBuf = auditXlsxRes.getSent();
    expect(Buffer.isBuffer(auditBuf)).toBe(true);
    expect((auditBuf as Buffer).subarray(0, 4)).toEqual(
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    );
    expect(auditXlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
    expect(auditXlsxRes.headers['Content-Disposition']).toContain(
      'filename="nexhr-worm-audit-logs.xlsx"',
    );
    expect(auditXlsxRes.headers['Cache-Control']).toBe('no-store');
    expect(auditXlsxRes.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(auditXlsxRes.headers['X-WORM-Chain-Head']).toBe(chainHead);
    expect(mockService.exportWormAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        action: 'SNAPSHOT_FROZEN',
        entityType: 'PAYROLL',
      }),
      'xlsx',
    );

    const auditCsvRes = makeMockRes();
    await auditController.exportAuditLogs(
      TENANT_ID,
      'csv',
      { action: 'SNAPSHOT_FROZEN', format: 'csv' },
      auditCsvRes.res,
    );
    expect(String(auditCsvRes.getSent()).startsWith(UTF8_BOM)).toBe(true);
    expect(auditCsvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
    expect(auditCsvRes.headers['Content-Disposition']).toContain(
      'filename="nexhr-worm-audit-logs.csv"',
    );
    expect(auditCsvRes.headers['X-WORM-Chain-Head']).toBe(chainHead);

    await expect(
      auditController.exportAuditLogs(
        TENANT_ID,
        'pdf',
        { format: 'pdf' },
        makeMockRes().res,
      ),
    ).rejects.toThrow(BadRequestException);

    // 2. GET /config/custom-fields/export — default xlsx + ?format=csv
    const cfgController = new DynamicConfigAuditController(
      mockService as unknown as DynamicConfigAuditService,
    );
    const cfXlsxRes = makeMockRes();
    await cfgController.exportCustomFields(
      TENANT_ID,
      'employees',
      undefined,
      { q: 'shirt' },
      cfXlsxRes.res,
    );
    expect(Buffer.isBuffer(cfXlsxRes.getSent())).toBe(true);
    expect(cfXlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
    expect(cfXlsxRes.headers['Content-Disposition']).toContain(
      'filename="nexhr-custom-fields.xlsx"',
    );
    expect(cfXlsxRes.headers['Cache-Control']).toBe('no-store');
    expect(cfXlsxRes.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(mockService.exportCustomFields).toHaveBeenCalledWith(
      TENANT_ID,
      'employees',
      { q: 'shirt' },
      'xlsx',
    );

    const cfCsvRes = makeMockRes();
    await cfgController.exportCustomFields(
      TENANT_ID,
      'employees',
      'csv',
      { q: 'shirt', format: 'csv' },
      cfCsvRes.res,
    );
    expect(String(cfCsvRes.getSent()).startsWith(UTF8_BOM)).toBe(true);
    expect(cfCsvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
    expect(cfCsvRes.headers['Content-Disposition']).toContain(
      'filename="nexhr-custom-fields.csv"',
    );

    // 3. GET /config/snapshots/:id/export — default xlsx + ?format=csv
    const snapXlsxRes = makeMockRes();
    await cfgController.exportSnapshot(
      TENANT_ID,
      SNAPSHOT_ID,
      undefined,
      {},
      snapXlsxRes.res,
    );
    expect(Buffer.isBuffer(snapXlsxRes.getSent())).toBe(true);
    expect(snapXlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
    expect(snapXlsxRes.headers['X-Snapshot-Frozen-Hash']).toBe(frozenHash);
    expect(snapXlsxRes.headers['Content-Disposition']).toContain(
      'filename="nexhr-snapshot-payroll-v2.xlsx"',
    );
    expect(snapXlsxRes.headers['Cache-Control']).toBe('no-store');
    expect(snapXlsxRes.headers['X-Content-Type-Options']).toBe('nosniff');

    const snapCsvRes = makeMockRes();
    await cfgController.exportSnapshot(
      TENANT_ID,
      SNAPSHOT_ID,
      'csv',
      { format: 'csv' },
      snapCsvRes.res,
    );
    expect(String(snapCsvRes.getSent()).startsWith(UTF8_BOM)).toBe(true);
    expect(snapCsvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
    expect(snapCsvRes.headers['X-Snapshot-Frozen-Hash']).toBe(frozenHash);
    expect(snapCsvRes.headers['Content-Disposition']).toContain(
      'filename="nexhr-snapshot-payroll-v2.csv"',
    );

    await expect(
      cfgController.exportSnapshot(
        TENANT_ID,
        SNAPSHOT_ID,
        undefined,
        { evil: '1' },
        makeMockRes().res,
      ),
    ).rejects.toThrow(BadRequestException);

    // 4. POST /config/reports/export — default xlsx base64 + format='csv' fallback
    const user = makeAuthUser(['HR_ADMIN']);
    const req = {
      rbacContext: {
        effectiveScope: 'TENANT' as const,
        actorUserId: USER_ID,
        actorEmployeeId: EMP_ID,
        actorBranchId: BRANCH_ID,
        actorDepartmentId: null,
      },
    };
    const reportXlsx = await cfgController.exportReportCsv(
      TENANT_ID,
      user,
      req,
      {
        entity: 'employees',
        selectFields: ['employeeCode'],
      },
    );
    expect(reportXlsx.format).toBe('xlsx');
    expect(reportXlsx.mimeType).toBe(XLSX_MIME_TYPE);
    expect(reportXlsx.contentEncoding).toBe('base64');
    expect(reportXlsx.csv).toBe('');
    expect(
      Buffer.from(reportXlsx.contentBase64 ?? '', 'base64').subarray(0, 4),
    ).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    const reportCsv = await cfgController.exportReportCsv(
      TENANT_ID,
      user,
      req,
      {
        entity: 'employees',
        selectFields: ['employeeCode'],
        format: 'csv',
      },
    );
    expect(reportCsv.format).toBe('csv');
    expect(reportCsv.mimeType).toBe(CSV_MIME_TYPE);
    expect(reportCsv.contentEncoding).toBe('utf-8');
    expect(reportCsv.csv.startsWith(UTF8_BOM)).toBe(true);
    expect(reportCsv.contentBase64).toBeUndefined();

    // Verify > MAX_BULK_ITEMS fails closed
    const tooManyIds = Array.from({ length: MAX_BULK_ITEMS + 1 }, (_, i) =>
      `55555555-5555-4555-8555-${String(i + 1).padStart(12, '0')}`,
    );
    expect(
      bulkDecideApprovalsSchema.safeParse({
        ids: tooManyIds,
        decision: 'APPROVE',
      }).success,
    ).toBe(false);

    // Verify versioned items[] & expectedTargetVersions & soloOwnerOverride + server-only stepUpVerified
    expect(
      bulkDecideApprovalsSchema.safeParse({
        items: [{ id: WORKFLOW_ID, expectedTargetVersion: 3 }],
        decision: 'APPROVE',
      }).success,
    ).toBe(true);
    expect(
      bulkDecideApprovalsSchema.safeParse({
        items: [
          { id: WORKFLOW_ID.toLowerCase(), expectedTargetVersion: 1 },
          { id: WORKFLOW_ID.toUpperCase(), expectedTargetVersion: 2 },
        ],
        decision: 'APPROVE',
      }).success,
    ).toBe(false);

    // Reject client attempting to spoof stepUpVerified in request body (.strict())
    expect(
      decideApprovalSchema.safeParse({
        decision: 'APPROVE',
        actualTargetVersion: 1,
        soloOwnerOverride: true,
        overrideReason: 'Emergency',
        stepUpVerified: true,
      }).success,
    ).toBe(false);

    // Accept valid 6-digit stepUpMfaCode and reject malformed codes
    expect(
      decideApprovalSchema.safeParse({
        decision: 'APPROVE',
        actualTargetVersion: 1,
        soloOwnerOverride: true,
        overrideReason: 'Emergency',
        stepUpMfaCode: '123456',
      }).success,
    ).toBe(true);
    expect(
      decideApprovalSchema.safeParse({
        decision: 'APPROVE',
        actualTargetVersion: 1,
        soloOwnerOverride: true,
        overrideReason: 'Emergency',
        stepUpMfaCode: '12345',
      }).success,
    ).toBe(false);
    expect(
      decideApprovalSchema.safeParse({
        decision: 'APPROVE',
        actualTargetVersion: 1,
        soloOwnerOverride: true,
        overrideReason: 'Emergency',
        stepUpMfaCode: 'abcdef',
      }).success,
    ).toBe(false);

    const decideMock = vi.fn().mockResolvedValue({ ok: true });
    const upsertMock = vi.fn().mockResolvedValue({ ok: true });
    const hardeningCtrl = new DynamicConfigAuditController({
      decideApproval: decideMock,
      upsertWorkflowPolicy: upsertMock,
    } as unknown as DynamicConfigAuditService);

    // Forward stepUpMfaCode without setting server-only stepUpVerified
    await hardeningCtrl.decideApproval(
      TENANT_ID,
      makeAuthUser(['OWNER']),
      {
        rbacContext: {
          effectiveScope: 'TENANT',
          actorUserId: USER_ID,
          actorEmployeeId: EMP_ID,
          actorBranchId: BRANCH_ID,
          actorDepartmentId: null,
        },
        headers: { 'idempotency-key': 'idem-totp-001' },
      },
      WORKFLOW_ID,
      {
        decision: 'APPROVE',
        actualTargetVersion: 2,
        soloOwnerOverride: true,
        overrideReason: 'Sole SME owner approval via TOTP',
        stepUpMfaCode: '654321',
      },
    );
    expect(decideMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        soloOwnerOverride: true,
        overrideReason: 'Sole SME owner approval via TOTP',
        stepUpMfaCode: '654321',
        idempotencyKey: 'idem-totp-001',
      }),
    );
    expect(decideMock.mock.calls[0][0].stepUpVerified).toBeUndefined();

    await hardeningCtrl.decideApproval(
      TENANT_ID,
      makeAuthUser(['OWNER']),
      {
        rbacContext: {
          effectiveScope: 'TENANT',
          actorUserId: USER_ID,
          actorEmployeeId: EMP_ID,
          actorBranchId: BRANCH_ID,
          actorDepartmentId: null,
          stepUpVerified: true,
        },
        headers: { 'idempotency-key': 'idem-key-123' },
      },
      WORKFLOW_ID,
      {
        decision: 'APPROVE',
        actualTargetVersion: 2,
        soloOwnerOverride: true,
        overrideReason: 'Sole SME owner approval',
      },
    );
    expect(decideMock).toHaveBeenCalledWith(
      expect.objectContaining({
        soloOwnerOverride: true,
        overrideReason: 'Sole SME owner approval',
        stepUpVerified: true,
        idempotencyKey: 'idem-key-123',
      }),
    );

    await hardeningCtrl.upsertWorkflowPolicy(
      TENANT_ID,
      'LEAVE_APPROVAL',
      {
        requireApproval: true,
        stages: [
          {
            stageOrder: 1,
            mode: 'SEQ',
            quorum: 1,
            approverType: 'ROLE',
            approverRef: 'HR_DIRECTOR',
          },
        ],
      },
      makeAuthUser(['OWNER']),
    );
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        actionKey: 'LEAVE_APPROVAL',
        actorUserId: USER_ID,
      }),
    );
  });
});
