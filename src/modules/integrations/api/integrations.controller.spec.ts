import 'reflect-metadata';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOW_AUTHENTICATED_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_PERMISSION_KEY,
  type PermissionRequirement,
} from '../../../common/decorators';
import { ProblemDetailsDto as CanonicalProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import * as IntegrationsDtos from './dto/integrations.dto';
import {
  BiometricRawLogListEnvelopeDto,
  BulkDeviceActionTypeDtoEnum,
  CreateBiometricDeviceDto,
  ProblemDetailsDto as ReExportedProblemDetailsDto,
  TelegramOutboxListEnvelopeDto,
} from './dto/integrations.dto';
import {
  IntegrationsController,
  StrictSerialNumberPipe,
} from './integrations.controller';

describe('IntegrationsController RBAC, Route Safety & DTO Validation', () => {
  it('declares canonical @RequirePermission on every route handler including all 6 Wave 6 endpoints', () => {
    const allowed = new Set([
      'integrations:devices:read',
      'integrations:devices:write',
      'integrations:devices:import',
      'integrations:devices:approve',
      'integrations:telegram:read',
      'integrations:telegram:write',
      'integrations:fx:read',
      'integrations:fx:write',
    ]);

    const proto = IntegrationsController.prototype;
    const methods = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== 'constructor',
    );

    const allowAuthenticatedRoutes = new Set([
      'issueTelegramLinkToken',
      'getTelegramLinkStatus',
      'unlinkTelegram',
    ]);
    const publicWebhookRoutes = new Set(['handleTelegramWebhook']);

    expect(methods.length).toBe(28);
    for (const methodName of methods) {
      const handler = proto[methodName as keyof IntegrationsController];
      if (allowAuthenticatedRoutes.has(methodName)) {
        expect(
          Reflect.getMetadata(ALLOW_AUTHENTICATED_KEY, handler),
          `Missing @AllowAuthenticated on ${methodName}`,
        ).toBe(true);
        continue;
      }
      if (publicWebhookRoutes.has(methodName)) {
        expect(
          Reflect.getMetadata(IS_PUBLIC_KEY, handler),
          `Missing @Public on ${methodName}`,
        ).toBe(true);
        continue;
      }
      const meta = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        handler,
      ) as PermissionRequirement | undefined;
      expect(meta, `Missing @RequirePermission on ${methodName}`).toBeDefined();
      expect(
        allowed.has(meta!.target),
        `Unexpected permission "${meta!.target}" on ${methodName}`,
      ).toBe(true);
    }

    const approveMeta = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      proto.approveDevice,
    ) as PermissionRequirement;
    const quarantineMeta = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      proto.quarantineDevice,
    ) as PermissionRequirement;
    const bulkActionMeta = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      proto.bulkDeviceAction,
    ) as PermissionRequirement;

    expect(approveMeta).toEqual({
      target: 'integrations:devices:approve',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(quarantineMeta).toEqual({
      target: 'integrations:devices:approve',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(bulkActionMeta).toEqual({
      target: 'integrations:devices:approve',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });

    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.exportDevices),
    ).toEqual(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.listDevices));
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.exportDeviceRawLogs),
    ).toEqual(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.listDeviceRawLogs),
    );
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.exportTelegramOutbox),
    ).toEqual(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.listTelegramOutbox),
    );
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        proto.downloadDeviceEnrollmentImportTemplate,
      ),
    ).toEqual(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.createDeviceEnrollment),
    );
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        proto.importDeviceEnrollmentsCsv,
      ),
    ).toEqual({
      target: 'integrations:devices:import',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.createDevice),
    ).toEqual({
      target: 'integrations:devices:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.updateDevice),
    ).toEqual({
      target: 'integrations:devices:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.upsertTelegramConfig),
    ).toEqual({
      target: 'integrations:telegram:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.upsertNbcRate),
    ).toEqual({
      target: 'integrations:fx:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });

    // Serial lookup MUST live under devices/by-serial/:serialNumber so it never collides with devices/:id
    expect(Reflect.getMetadata(PATH_METADATA, proto.getDeviceBySerial)).toBe(
      'devices/by-serial/:serialNumber',
    );
  });

  it('registers all static paths BEFORE parameterized :id routes, sets dual .xlsx/.csv Swagger contracts, and declares zero bare Object DTO properties', () => {
    const proto = IntegrationsController.prototype;
    const methods = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== 'constructor',
    );
    const indexOf = (name: keyof IntegrationsController) =>
      methods.indexOf(name);

    // Static device routes MUST precede parameterized devices/:id routes
    expect(indexOf('exportDevices')).toBeLessThan(indexOf('updateDevice'));
    expect(indexOf('bulkDeviceAction')).toBeLessThan(indexOf('updateDevice'));
    expect(indexOf('checkCommandSafety')).toBeLessThan(indexOf('updateDevice'));
    expect(indexOf('getDeviceBySerial')).toBeLessThan(indexOf('updateDevice'));
    expect(indexOf('exportTelegramOutbox')).toBeLessThan(
      indexOf('listTelegramOutbox'),
    );

    const spreadsheetRoutes: Array<keyof IntegrationsController> = [
      'exportDevices',
      'exportDeviceRawLogs',
      'exportTelegramOutbox',
      'downloadDeviceEnrollmentImportTemplate',
    ];
    for (const methodName of spreadsheetRoutes) {
      const produces = Reflect.getMetadata(
        'swagger/apiProduces',
        proto[methodName],
      ) as string[] | undefined;
      expect(produces, `Missing @ApiProduces on ${methodName}`).toEqual([
        XLSX_MIME_TYPE,
        CSV_MIME_TYPE,
      ]);

      const responses = Reflect.getMetadata(
        'swagger/apiResponse',
        proto[methodName],
      ) as Record<string, { content?: Record<string, unknown> }> | undefined;
      expect(
        Object.keys(responses?.['200']?.content ?? {}),
        `Missing dual content map on ${methodName}`,
      ).toEqual(expect.arrayContaining([XLSX_MIME_TYPE, CSV_MIME_TYPE]));
    }

    // Zero bare Object Swagger metadata across all DTOs in integrations.dto.ts
    for (const [exportName, exportedVal] of Object.entries(IntegrationsDtos)) {
      if (typeof exportedVal !== 'function' || !exportedVal.prototype) continue;
      const fields: string[] =
        Reflect.getMetadata(
          'swagger/apiModelPropertiesArray',
          exportedVal.prototype,
        ) ?? [];
      for (const rawField of fields) {
        const propName = rawField.replace(/^:/, '');
        const meta = Reflect.getMetadata(
          'swagger/apiModelProperties',
          exportedVal.prototype,
          propName,
        ) as { type?: unknown } | undefined;
        expect(
          meta?.type,
          `${exportName}.${propName} must declare an explicit Swagger type`,
        ).toBeDefined();
        expect(
          meta?.type,
          `${exportName}.${propName} must not use bare Object in @ApiProperty`,
        ).not.toBe(Object);
      }
    }
  });

  it('uses canonical ProblemDetailsDto and validates BiometricProtocol + fieldMapProfile (including TM20) via @IsEnum', () => {
    expect(ReExportedProblemDetailsDto).toBe(CanonicalProblemDetailsDto);

    const validTm20 = plainToInstance(CreateBiometricDeviceDto, {
      branchId: '44444444-4444-4444-8444-444444444444',
      serialNumber: 'TM20-001',
      modelName: 'TM20',
      protocol: 'TIMMY_AIFACE_WS',
      fieldMapProfile: 'TM20',
      hwFingerprint: 'sha256-fp-1',
      allowedCidrs: ['203.0.113.10/32', '2001:db8::/48'],
    });
    expect(validateSync(validTm20)).toHaveLength(0);

    const invalidProtocol = plainToInstance(CreateBiometricDeviceDto, {
      branchId: '44444444-4444-4444-8444-444444444444',
      serialNumber: 'TM-BAD',
      protocol: 'TIMMY_WS', // invalid non-schema enum string
      fieldMapProfile: 'UNKNOWN_PROFILE',
    });
    const errors = validateSync(invalidProtocol);
    expect(errors.map((e) => e.property)).toEqual(
      expect.arrayContaining(['protocol', 'fieldMapProfile']),
    );
  });

  it('parses ListQueryDto params and forwards them for Tier-1 envelopes and additive device list filters', async () => {
    const rawLogsEnvelope = {
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 10 },
      facets: { status: [{ value: 'MAPPED', count: 3 }] },
    };
    const outboxEnvelope = {
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 15 },
      facets: { status: [{ value: 'SENT', count: 5 }] },
    };

    const serviceMock = {
      listDevices: vi.fn().mockResolvedValue([]),
      listDeviceRawLogs: vi.fn().mockResolvedValue(rawLogsEnvelope),
      listTelegramOutbox: vi.fn().mockResolvedValue(outboxEnvelope),
    };
    const controller = new IntegrationsController(serviceMock as never);
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const deviceId = '22222222-2222-4222-8222-222222222222';

    await controller.listDevices(tenantId, {
      q: 'TM20',
      sortBy: 'serialNumber',
      limit: 5,
    });
    expect(serviceMock.listDevices).toHaveBeenCalledWith(tenantId, {
      q: 'TM20',
      sortBy: 'serialNumber',
      limit: 5,
    });

    const rawRes = await controller.listDeviceRawLogs(tenantId, deviceId, {
      search: ' \u200B101 ',
      status: 'MAPPED',
      fromDate: '2026-12-01',
      toDate: '2026-12-25',
      sortBy: 'deviceTime',
      sortDir: 'asc',
      limit: 10,
      includeFacets: true,
    } as never);
    expect(rawRes).toEqual(rawLogsEnvelope);
    expect(serviceMock.listDeviceRawLogs).toHaveBeenCalledWith(
      tenantId,
      deviceId,
      {
        q: '101',
        status: 'MAPPED',
        dateFrom: '2026-12-01',
        dateTo: '2026-12-25',
        sortBy: 'deviceTime',
        sortDir: 'asc',
        limit: 10,
        includeFacets: true,
      },
    );

    const outboxRes = await controller.listTelegramOutbox(tenantId, {
      q: 'TEST_MESSAGE',
      status: 'SENT',
      limit: 15,
      includeFacets: true,
    } as never);
    expect(outboxRes).toEqual(outboxEnvelope);
    expect(serviceMock.listTelegramOutbox).toHaveBeenCalledWith(tenantId, {
      q: 'TEST_MESSAGE',
      status: 'SENT',
      sortDir: 'desc',
      limit: 15,
      includeFacets: true,
    });

    expect(BiometricRawLogListEnvelopeDto.name).toBe(
      'BiometricRawLogListEnvelopeDto',
    );
    expect(TelegramOutboxListEnvelopeDto.name).toBe(
      'TelegramOutboxListEnvelopeDto',
    );
  });

  it('delegates all 5 Wave 11 Excel/CSV routes + bulkDeviceAction to IntegrationsService with hardened headers', async () => {
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const deviceId = '22222222-2222-4222-8222-222222222222';
    const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const fakeXlsx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

    const createMockRes = () => {
      const headers = new Map<string, string>();
      let body: Buffer | string | undefined;
      const res: SpreadsheetHttpResponseLike = {
        setHeader: vi.fn((name: string, value: string) => {
          headers.set(name, value);
        }),
        send: vi.fn((payload: Buffer | string) => {
          body = payload;
        }),
      };
      return { res, headers, getBody: () => body };
    };

    const serviceMock = {
      exportDevicesXlsx: vi.fn().mockResolvedValue(fakeXlsx),
      exportDevicesCsv: vi.fn().mockResolvedValue('\uFEFFdeviceId\r\n'),
      exportDeviceRawLogsXlsx: vi.fn().mockResolvedValue(fakeXlsx),
      exportDeviceRawLogsCsv: vi.fn().mockResolvedValue('\uFEFFrawLogId\r\n'),
      exportTelegramOutboxXlsx: vi.fn().mockResolvedValue(fakeXlsx),
      exportTelegramOutboxCsv: vi.fn().mockResolvedValue('\uFEFFoutboxId\r\n'),
      getDeviceEnrollmentImportTemplateXlsx: vi.fn().mockResolvedValue(fakeXlsx),
      getDeviceEnrollmentImportTemplateCsv: vi
        .fn()
        .mockResolvedValue('\uFEFFemployeeCode,deviceUserId,biometricMethod\r\n'),
      importDeviceEnrollmentsCsv: vi.fn().mockResolvedValue({
        deviceId,
        dryRun: true,
        valid: true,
        totalRows: 1,
        validRows: 1,
        invalidRows: 0,
        createdCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        auditId: null,
        rows: [],
      }),
      bulkDeviceAction: vi.fn().mockResolvedValue({
        total: 1,
        succeeded: 1,
        failed: 0,
        results: [],
      }),
    };
    const controller = new IntegrationsController(serviceMock as never);

    // 1. exportDevices: default .xlsx + ?format=csv
    const devXlsx = createMockRes();
    await controller.exportDevices(tenantId, { q: 'TM20' }, devXlsx.res);
    expect(serviceMock.exportDevicesXlsx).toHaveBeenCalledWith(tenantId, {
      q: 'TM20',
    });
    expect(devXlsx.headers.get('Content-Type')).toBe(XLSX_MIME_TYPE);
    expect(devXlsx.headers.get('Content-Disposition')).toContain(
      'nexhr-biometric-devices.xlsx',
    );
    expect(devXlsx.headers.get('Cache-Control')).toBe('no-store');
    expect(devXlsx.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(Buffer.isBuffer(devXlsx.getBody())).toBe(true);

    const devCsv = createMockRes();
    await controller.exportDevices(
      tenantId,
      { q: 'TM20', format: 'csv' },
      devCsv.res,
    );
    expect(serviceMock.exportDevicesCsv).toHaveBeenCalledWith(tenantId, {
      q: 'TM20',
    });
    expect(devCsv.headers.get('Content-Type')).toBe(CSV_MIME_TYPE);
    expect(devCsv.headers.get('Content-Disposition')).toContain(
      'nexhr-biometric-devices.csv',
    );

    // 2. exportDeviceRawLogs: default .xlsx + ?format=csv
    const rawXlsx = createMockRes();
    await controller.exportDeviceRawLogs(
      tenantId,
      deviceId,
      { status: 'MAPPED' },
      rawXlsx.res,
    );
    expect(serviceMock.exportDeviceRawLogsXlsx).toHaveBeenCalledWith(
      tenantId,
      deviceId,
      { status: 'MAPPED' },
    );
    expect(rawXlsx.headers.get('Content-Type')).toBe(XLSX_MIME_TYPE);
    expect(rawXlsx.headers.get('Content-Disposition')).toContain(
      'nexhr-device-raw-logs.xlsx',
    );

    const rawCsv = createMockRes();
    await controller.exportDeviceRawLogs(
      tenantId,
      deviceId,
      { status: 'MAPPED', format: 'csv' },
      rawCsv.res,
    );
    expect(serviceMock.exportDeviceRawLogsCsv).toHaveBeenCalledWith(
      tenantId,
      deviceId,
      { status: 'MAPPED' },
    );
    expect(rawCsv.headers.get('Content-Type')).toBe(CSV_MIME_TYPE);

    // 3. exportTelegramOutbox: default .xlsx + ?format=csv
    const tgXlsx = createMockRes();
    await controller.exportTelegramOutbox(
      tenantId,
      { status: 'SENT' },
      tgXlsx.res,
    );
    expect(serviceMock.exportTelegramOutboxXlsx).toHaveBeenCalledWith(
      tenantId,
      { status: 'SENT' },
    );
    expect(tgXlsx.headers.get('Content-Type')).toBe(XLSX_MIME_TYPE);
    expect(tgXlsx.headers.get('Content-Disposition')).toContain(
      'nexhr-telegram-outbox.xlsx',
    );

    const tgCsv = createMockRes();
    await controller.exportTelegramOutbox(
      tenantId,
      { status: 'SENT', format: 'csv' },
      tgCsv.res,
    );
    expect(serviceMock.exportTelegramOutboxCsv).toHaveBeenCalledWith(tenantId, {
      status: 'SENT',
    });
    expect(tgCsv.headers.get('Content-Type')).toBe(CSV_MIME_TYPE);

    // 4. downloadDeviceEnrollmentImportTemplate: default 2-sheet .xlsx + ?format=csv + invalid format rejection
    const tplXlsx = createMockRes();
    await controller.downloadDeviceEnrollmentImportTemplate(
      tenantId,
      deviceId,
      {},
      tplXlsx.res,
    );
    expect(
      serviceMock.getDeviceEnrollmentImportTemplateXlsx,
    ).toHaveBeenCalledWith(tenantId, deviceId);
    expect(tplXlsx.headers.get('Content-Type')).toBe(XLSX_MIME_TYPE);
    expect(tplXlsx.headers.get('Content-Disposition')).toContain(
      'nexhr-device-enrollments-import-template.xlsx',
    );

    const tplCsv = createMockRes();
    await controller.downloadDeviceEnrollmentImportTemplate(
      tenantId,
      deviceId,
      { format: 'csv' },
      tplCsv.res,
    );
    expect(
      serviceMock.getDeviceEnrollmentImportTemplateCsv,
    ).toHaveBeenCalledWith(tenantId, deviceId);
    expect(tplCsv.headers.get('Content-Type')).toBe(CSV_MIME_TYPE);

    await expect(
      controller.downloadDeviceEnrollmentImportTemplate(
        tenantId,
        deviceId,
        { format: 'xml' as never },
        createMockRes().res,
      ),
    ).rejects.toThrow(BadRequestException);

    // 5. importDeviceEnrollmentsCsv: legacy CSV AND .xlsx base64 upload
    await controller.importDeviceEnrollmentsCsv(tenantId, actorId, deviceId, {
      csvText: 'employeeCode,deviceUserId,biometricMethod\nEMP-001,101,FACE',
      dryRun: true,
    });
    expect(serviceMock.importDeviceEnrollmentsCsv).toHaveBeenLastCalledWith(
      tenantId,
      deviceId,
      {
        csvText: 'employeeCode,deviceUserId,biometricMethod\nEMP-001,101,FACE',
        dryRun: true,
      },
      actorId,
    );

    await controller.importDeviceEnrollmentsCsv(tenantId, actorId, deviceId, {
      fileBase64: fakeXlsx.toString('base64'),
      fileName: 'enrollments.xlsx',
      dryRun: true,
    });
    expect(serviceMock.importDeviceEnrollmentsCsv).toHaveBeenLastCalledWith(
      tenantId,
      deviceId,
      {
        fileBase64: fakeXlsx.toString('base64'),
        fileName: 'enrollments.xlsx',
        dryRun: true,
      },
      actorId,
    );

    // 6. bulkDeviceAction
    await controller.bulkDeviceAction(tenantId, actorId, {
      ids: [deviceId],
      action: BulkDeviceActionTypeDtoEnum.APPROVE,
      reason: 'Batch approval',
    });
    expect(serviceMock.bulkDeviceAction).toHaveBeenCalledWith(
      tenantId,
      {
        ids: [deviceId],
        action: BulkDeviceActionTypeDtoEnum.APPROVE,
        reason: 'Batch approval',
      },
      actorId,
    );
  });

  it('fails closed on getDeviceBySerial and new endpoints when tenantId is missing or whitespace', async () => {
    const serviceMock = {
      findDeviceBySerial: vi.fn(),
      exportDevicesXlsx: vi.fn(),
      exportDevicesCsv: vi.fn(),
      bulkDeviceAction: vi.fn(),
    };
    const controller = new IntegrationsController(serviceMock as never);
    const noopRes: SpreadsheetHttpResponseLike = {
      setHeader: vi.fn(),
      send: vi.fn(),
    };

    await expect(
      controller.getDeviceBySerial(null, 'TM20-001'),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      controller.getDeviceBySerial('   ', 'TM20-001'),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      controller.exportDevices(null, {}, noopRes),
    ).rejects.toThrow(UnauthorizedException);
    expect(() =>
      controller.bulkDeviceAction('', undefined, {
        ids: ['22222222-2222-4222-8222-222222222222'],
        action: BulkDeviceActionTypeDtoEnum.QUARANTINE,
      }),
    ).toThrow(UnauthorizedException);
    expect(serviceMock.findDeviceBySerial).not.toHaveBeenCalled();
  });

  it('enforces StrictUuidPipe on ALL :id routes and StrictSerialNumberPipe on :serialNumber', () => {
    const idTargetMethods: Array<keyof IntegrationsController> = [
      'updateDevice',
      'approveDevice',
      'quarantineDevice',
      'downloadDeviceEnrollmentImportTemplate',
      'importDeviceEnrollmentsCsv',
      'createDeviceEnrollment',
      'queueSyncCommand',
      'exportDeviceRawLogs',
      'listDeviceRawLogs',
    ];
    for (const methodName of idTargetMethods) {
      const argsMeta = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        IntegrationsController,
        methodName,
      ) as Record<string, { data?: unknown; pipes?: Array<{ name?: string }> }>;
      const idParamEntry = Object.values(argsMeta ?? {}).find(
        (entry) => entry?.data === 'id',
      );
      expect(idParamEntry, `Missing @Param('id') on ${methodName}`).toBeDefined();
      const hasStrictUuidPipe = (idParamEntry?.pipes ?? []).some(
        (p) =>
          p?.name === 'StrictUuidPipe' ||
          p?.constructor?.name === 'StrictUuidPipe',
      );
      expect(
        hasStrictUuidPipe,
        `Missing StrictUuidPipe on ${methodName}`,
      ).toBe(true);
    }

    const serialArgsMeta = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      IntegrationsController,
      'getDeviceBySerial',
    ) as Record<string, { data?: unknown; pipes?: Array<{ name?: string }> }>;
    const serialEntry = Object.values(serialArgsMeta ?? {}).find(
      (entry) => entry?.data === 'serialNumber',
    );
    expect(serialEntry).toBeDefined();
    expect(
      (serialEntry?.pipes ?? []).some(
        (p) =>
          p?.name === 'StrictSerialNumberPipe' ||
          p?.constructor?.name === 'StrictSerialNumberPipe',
      ),
    ).toBe(true);

    const pipe = new StrictSerialNumberPipe();
    expect(pipe.transform('TM-AI06F-0001')).toBe('TM-AI06F-0001');
    expect(pipe.transform('TM20:01_A.2')).toBe('TM20:01_A.2');
    for (const bad of [
      '',
      '../etc/passwd',
      'TM..001',
      '.leading-dot',
      'TM 001',
      'TM\r\n001',
      'TM\x00001',
      'A'.repeat(65),
      'TM/001',
    ]) {
      expect(() => pipe.transform(bad), `expected "${bad}" to fail`).toThrow(
        BadRequestException,
      );
    }
  });
});
