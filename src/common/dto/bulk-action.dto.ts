import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsUUID,
} from 'class-validator';
import { z } from 'zod';
import { UUID_REGEX } from '../utils/uuid.util';

export const MAX_BULK_ITEMS = 200;

export enum BulkItemStatus {
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
  SKIPPED = 'SKIPPED',
}

/**
 * Per-item outcome entry for canonical NEXHR bulk endpoints.
 * Explicitly typed with Swagger `@ApiProperty` metadata (zero bare `Object` types).
 */
export class BulkItemResultDto {
  @ApiProperty({
    type: String,
    description: 'Identifier of the processed item (UUID, code, or row reference).',
    example: '44444444-4444-4444-8444-444444444441',
  })
  id!: string;

  @ApiProperty({
    enum: BulkItemStatus,
    enumName: 'BulkItemStatus',
    example: BulkItemStatus.SUCCEEDED,
  })
  status!: BulkItemStatus;

  @ApiProperty({
    type: Boolean,
    description: 'True when status === SUCCEEDED.',
    example: true,
  })
  ok!: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Stable machine-readable error code when status is FAILED or SKIPPED.',
    example: null,
  })
  errorCode?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Human-readable diagnostic message when status is FAILED or SKIPPED.',
    example: null,
  })
  message?: string | null;
}

/**
 * Canonical response envelope for bulk actions across all NEXHR modules.
 */
export class BulkActionResponseDto {
  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: MAX_BULK_ITEMS,
    example: 10,
  })
  total!: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: MAX_BULK_ITEMS,
    example: 9,
  })
  succeeded!: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: MAX_BULK_ITEMS,
    example: 1,
  })
  failed!: number;

  @ApiProperty({
    type: [BulkItemResultDto],
    description: 'Ordered per-item execution results.',
  })
  results!: BulkItemResultDto[];
}

/**
 * Reusable request DTO base for bulk endpoints targeting up to `MAX_BULK_ITEMS` unique UUIDs.
 */
export class BulkIdsRequestDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MAX_BULK_ITEMS,
    uniqueItems: true,
    description: `Target record UUIDs (1 to ${MAX_BULK_ITEMS} unique identifiers).`,
    example: ['44444444-4444-4444-8444-444444444441'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_ITEMS)
  @ArrayUnique((id: unknown) => (typeof id === 'string' ? id.toLowerCase() : id))
  @IsUUID('all', { each: true })
  ids!: string[];
}

/**
 * Strict Zod schema matching `BulkIdsRequestDto` for Zod-validated controllers.
 */
export const bulkIdsSchema = z
  .object({
    ids: z
      .array(z.string().regex(UUID_REGEX, 'Each id must be a valid UUID.'))
      .min(1, 'At least one id is required.')
      .max(MAX_BULK_ITEMS, `At most ${MAX_BULK_ITEMS} items are allowed per bulk request.`)
      .refine(
        (items) => new Set(items.map((id) => id.toLowerCase())).size === items.length,
        { message: 'ids must not contain duplicates.' },
      ),
  })
  .strict();

export type BulkIdsInput = z.output<typeof bulkIdsSchema>;

/**
 * Aggregates ordered `BulkItemResultDto[]` entries into a canonical `BulkActionResponseDto`.
 */
export function buildBulkActionResponse(
  results: readonly BulkItemResultDto[],
): BulkActionResponseDto {
  if (results.length > MAX_BULK_ITEMS) {
    throw new BadRequestException(
      `Bulk action cannot exceed ${MAX_BULK_ITEMS} items.`,
    );
  }

  let succeeded = 0;
  let failed = 0;
  const normalizedResults: BulkItemResultDto[] = results.map((item) => {
    const isOk = item.status === BulkItemStatus.SUCCEEDED && item.ok !== false;
    if (isOk) {
      succeeded += 1;
    } else {
      failed += 1;
    }
    return {
      id: item.id,
      status: item.status,
      ok: isOk,
      errorCode: item.errorCode ?? null,
      message: item.message ?? null,
    };
  });

  return {
    total: normalizedResults.length,
    succeeded,
    failed,
    results: normalizedResults,
  };
}
