import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import {
  BulkActionResponseDto,
  BulkIdsRequestDto,
  BulkItemResultDto,
  BulkItemStatus,
  MAX_BULK_ITEMS,
  buildBulkActionResponse,
  bulkIdsSchema,
} from './bulk-action.dto';

const UUID_1 = '550e8400-e29b-41d4-a716-446655440000';
const UUID_2 = '22222222-2222-4222-8222-222222222222';

describe('bulk-action.dto', () => {
  it('enforces MAX_BULK_ITEMS = 200 and aggregates BulkActionResponseDto counts accurately', () => {
    expect(MAX_BULK_ITEMS).toBe(200);

    const response = buildBulkActionResponse([
      {
        id: UUID_1,
        status: BulkItemStatus.SUCCEEDED,
        ok: true,
      },
      {
        id: UUID_2,
        status: BulkItemStatus.FAILED,
        ok: false,
        errorCode: 'SOD_VIOLATION',
        message: 'Self-approval is forbidden.',
      },
    ]);

    expect(response).toEqual({
      total: 2,
      succeeded: 1,
      failed: 1,
      results: [
        {
          id: UUID_1,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        },
        {
          id: UUID_2,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'SOD_VIOLATION',
          message: 'Self-approval is forbidden.',
        },
      ],
    });

    const oversized = Array.from({ length: MAX_BULK_ITEMS + 1 }, (_, i) => ({
      id: `item-${i}`,
      status: BulkItemStatus.SUCCEEDED,
      ok: true,
    }));
    expect(() => buildBulkActionResponse(oversized)).toThrow(BadRequestException);
  });

  it('validates BulkIdsRequestDto and bulkIdsSchema bounds, UUID format, uniqueness, and strict keys', async () => {
    const validDto = plainToInstance(BulkIdsRequestDto, {
      ids: [UUID_1, UUID_2],
    });
    expect(await validate(validDto)).toHaveLength(0);

    const emptyDto = plainToInstance(BulkIdsRequestDto, { ids: [] });
    expect((await validate(emptyDto)).length).toBeGreaterThan(0);

    const dupDto = plainToInstance(BulkIdsRequestDto, {
      ids: [UUID_1, UUID_1],
    });
    expect((await validate(dupDto)).length).toBeGreaterThan(0);

    const mixedCaseDupDto = plainToInstance(BulkIdsRequestDto, {
      ids: [UUID_1.toLowerCase(), UUID_1.toUpperCase()],
    });
    expect((await validate(mixedCaseDupDto)).length).toBeGreaterThan(0);

    const badUuidDto = plainToInstance(BulkIdsRequestDto, {
      ids: ['not-a-uuid'],
    });
    expect((await validate(badUuidDto)).length).toBeGreaterThan(0);

    // Zod schema checks
    expect(bulkIdsSchema.safeParse({ ids: [UUID_1, UUID_2] }).success).toBe(true);
    expect(bulkIdsSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(
      bulkIdsSchema.safeParse({ ids: [UUID_1, UUID_1.toUpperCase()] }).success,
    ).toBe(false);
    expect(
      bulkIdsSchema.safeParse({ ids: [UUID_1], extra: 'forbid' }).success,
    ).toBe(false);
  });

  it('declares explicit Swagger @ApiProperty metadata with zero bare Object types', () => {
    const dtoClasses = [
      BulkItemResultDto,
      BulkActionResponseDto,
      BulkIdsRequestDto,
    ];

    for (const dtoCls of dtoClasses) {
      const propKeys: string[] =
        Reflect.getMetadata(
          'swagger/apiModelPropertiesArray',
          dtoCls.prototype,
        ) ?? [];
      expect(propKeys.length).toBeGreaterThan(0);

      for (const rawKey of propKeys) {
        const propName = rawKey.startsWith(':') ? rawKey.slice(1) : rawKey;
        const meta = Reflect.getMetadata(
          'swagger/apiModelProperties',
          dtoCls.prototype,
          propName,
        ) as Record<string, unknown> | undefined;
        expect(meta, `${dtoCls.name}.${propName} missing Swagger metadata`).toBeDefined();
        expect(meta?.type, `${dtoCls.name}.${propName} must not use bare Object`).not.toBe(
          Object,
        );
        if (Array.isArray(meta?.type)) {
          expect(meta.type[0]).not.toBe(Object);
          expect(meta.type[0]).not.toBe('object');
        }
      }
    }
  });
});
