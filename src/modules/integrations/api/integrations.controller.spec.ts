import { UnauthorizedException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import {
  REQUIRE_PERMISSION_KEY,
  type PermissionRequirement,
} from '../../../common/decorators';
import { ProblemDetailsDto as CanonicalProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import {
  BiometricRawLogListEnvelopeDto,
  CreateBiometricDeviceDto,
  ProblemDetailsDto as ReExportedProblemDetailsDto,
  TelegramOutboxListEnvelopeDto,
} from './dto/integrations.dto';
import { IntegrationsController } from './integrations.controller';

describe('IntegrationsController RBAC, Route Safety & DTO Validation', () => {
  it('declares canonical @RequirePermission on every route handler including approve & quarantine', () => {
    const allowed = new Set([
      'integrations:devices:read',
      'integrations:devices:write',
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

    expect(methods.length).toBe(18);
    for (const methodName of methods) {
      const handler = proto[methodName as keyof IntegrationsController];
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

    // Serial lookup MUST live under devices/by-serial/:serialNumber so it never collides with devices/:id
    expect(Reflect.getMetadata(PATH_METADATA, proto.getDeviceBySerial)).toBe(
      'devices/by-serial/:serialNumber',
    );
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

  it('fails closed on getDeviceBySerial when tenantId is missing or whitespace', async () => {
    const serviceMock = {
      findDeviceBySerial: vi.fn(),
    };
    const controller = new IntegrationsController(serviceMock as never);

    await expect(
      controller.getDeviceBySerial(null, 'TM20-001'),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      controller.getDeviceBySerial('   ', 'TM20-001'),
    ).rejects.toThrow(UnauthorizedException);
    expect(serviceMock.findDeviceBySerial).not.toHaveBeenCalled();
  });

  it('enforces ParseUUIDPipe on all :id route parameters', () => {
    const targetMethods: Array<keyof IntegrationsController> = [
      'updateDevice',
      'approveDevice',
      'quarantineDevice',
      'createDeviceEnrollment',
      'queueSyncCommand',
      'listDeviceRawLogs',
    ];
    for (const methodName of targetMethods) {
      const argsMeta = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        IntegrationsController,
        methodName,
      ) as Record<string, { data?: unknown; pipes?: Array<{ name?: string }> }>;
      const idParamEntry = Object.values(argsMeta ?? {}).find(
        (entry) => entry?.data === 'id',
      );
      expect(idParamEntry, `Missing @Param('id') on ${methodName}`).toBeDefined();
      const hasUuidPipe = (idParamEntry?.pipes ?? []).some(
        (p) => p?.name === 'ParseUUIDPipe' || p?.constructor?.name === 'ParseUUIDPipe',
      );
      expect(hasUuidPipe, `Missing ParseUUIDPipe on ${methodName}`).toBe(true);
    }
  });
});
