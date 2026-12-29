import { BadRequestException, type Type } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type as TransformType } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { z } from 'zod';
import { normalizeBilingualQuery } from '../utils/bilingual-search.util';
import { findPrototypePollutionKey } from '../utils/prototype-pollution.util';

export enum SortDirection {
  ASC = 'asc',
  DESC = 'desc',
}

function parseOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (value === true || value === 'true' || value === '1') {
    return true;
  }
  if (value === false || value === 'false' || value === '0') {
    return false;
  }
  return undefined;
}

/**
 * Standard list query DTO supporting bilingual search, date ranges,
 * safe sort direction, keyset pagination, and optional facet buckets.
 */
export class ListQueryDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Bilingual search query (Khmer / English).',
    example: 'សុភា',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Inclusive lower date bound (ISO-8601 date or timestamp).',
    example: '2026-01-01',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  dateFrom?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Inclusive upper date bound (ISO-8601 date or timestamp).',
    example: '2026-12-31',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  dateTo?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Allowlisted sort field key.',
    example: 'createdAt',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sortBy?: string;

  @ApiPropertyOptional({
    enum: SortDirection,
    default: SortDirection.DESC,
    description: 'Sort direction.',
  })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir: SortDirection = SortDirection.DESC;

  @ApiPropertyOptional({
    type: String,
    description: 'Opaque base64url keyset pagination cursor.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;

  @ApiPropertyOptional({
    type: Number,
    default: 25,
    minimum: 1,
    maximum: 200,
    description: 'Maximum number of records to return.',
  })
  @IsOptional()
  @TransformType(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit: number = 25;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description: 'When true, returns grouped facet counts alongside items.',
  })
  @IsOptional()
  @Transform(({ obj, value }) => {
    const raw =
      obj && typeof obj === 'object' && 'includeFacets' in obj
        ? (obj as Record<string, unknown>).includeFacets
        : value;
    return parseOptionalBoolean(raw) ?? false;
  })
  @IsBoolean()
  includeFacets: boolean = false;
}

export class FacetBucketDto {
  @ApiProperty({ type: String, example: 'ACTIVE' })
  value!: string;

  @ApiProperty({ type: Number, example: 42 })
  count!: number;
}

export class PageInfoDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'eyJpZCI6ImVtcF8xMjMifQ',
  })
  nextCursor!: string | null;

  @ApiProperty({ type: Boolean, example: true })
  hasNextPage!: boolean;

  @ApiProperty({ type: Number, example: 25 })
  limit!: number;

  @ApiPropertyOptional({ type: Number, example: 120 })
  total?: number;
}

export interface ListEnvelope<T> {
  items: T[];
  pageInfo: PageInfoDto;
  facets?: Record<string, FacetBucketDto[]>;
}

/**
 * Factory creating a named Swagger response DTO class for `ListEnvelope<T>`.
 */
export function createListEnvelopeDto<T>(
  ItemDto: Type<T>,
  className: string,
): Type<ListEnvelope<T>> {
  class GeneratedListEnvelopeDto implements ListEnvelope<T> {
    @ApiProperty({ type: [ItemDto] })
    items!: T[];

    @ApiProperty({ type: PageInfoDto })
    pageInfo!: PageInfoDto;

    @ApiPropertyOptional({
      type: 'object',
      additionalProperties: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            value: { type: 'string' },
            count: { type: 'number' },
          },
          required: ['value', 'count'],
        },
      },
    })
    facets?: Record<string, FacetBucketDto[]>;
  }

  Object.defineProperty(GeneratedListEnvelopeDto, 'name', {
    value: className,
  });

  return GeneratedListEnvelopeDto;
}

export interface ParsedListQuery {
  q?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortDir: SortDirection;
  cursor?: string;
  limit: number;
  includeFacets: boolean;
}

const rawListQuerySchema = z.object({
  q: z.string().max(500).optional(),
  search: z.string().max(500).optional(),
  dateFrom: z.string().max(64).optional(),
  fromDate: z.string().max(64).optional(),
  dateTo: z.string().max(64).optional(),
  toDate: z.string().max(64).optional(),
  sortBy: z.string().max(100).optional(),
  sortDir: z
    .string()
    .optional()
    .transform((v) => {
      if (!v) return SortDirection.DESC;
      const lower = v.trim().toLowerCase();
      return lower === SortDirection.ASC
        ? SortDirection.ASC
        : SortDirection.DESC;
    }),
  cursor: z.string().max(2048).optional(),
  limit: z.preprocess((v) => {
    if (v === undefined || v === null || v === '') return 25;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : 25;
  }, z.number().int().min(1).max(200)),
  includeFacets: z.preprocess(
    (v) => v === true || v === 'true' || v === '1',
    z.boolean(),
  ),
});

function pickFirstString(
  primary: unknown,
  legacy: unknown,
): string | undefined {
  if (typeof primary === 'string' && primary.trim().length > 0) {
    return primary;
  }
  if (typeof legacy === 'string' && legacy.trim().length > 0) {
    return legacy;
  }
  return undefined;
}

/**
 * Parses and normalizes raw HTTP query parameters into a strongly-typed
 * `ParsedListQuery`. Supports legacy aliases (`search` -> `q`, `fromDate` ->
 * `dateFrom`, `toDate` -> `dateTo`).
 */
export function parseListQuery(
  rawQuery: Record<string, unknown>,
): ParsedListQuery {
  const normalizedInput = {
    ...rawQuery,
    q: pickFirstString(rawQuery.q, rawQuery.search),
    dateFrom: pickFirstString(rawQuery.dateFrom, rawQuery.fromDate),
    dateTo: pickFirstString(rawQuery.dateTo, rawQuery.toDate),
    sortBy: typeof rawQuery.sortBy === 'string' ? rawQuery.sortBy : undefined,
    sortDir:
      typeof rawQuery.sortDir === 'string' ? rawQuery.sortDir : undefined,
    cursor: typeof rawQuery.cursor === 'string' ? rawQuery.cursor : undefined,
  };

  const parsedResult = rawListQuerySchema.safeParse(normalizedInput);
  if (!parsedResult.success) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/validation-error',
      title: 'Bad Request',
      detail: 'Invalid list query parameters.',
      errors: parsedResult.error.issues.map((issue) => ({
        field: issue.path.join('.') || undefined,
        code: issue.code,
        message: issue.message,
      })),
    });
  }
  const parsed = parsedResult.data;

  const q = normalizeBilingualQuery(parsed.q);
  const dateFrom = parsed.dateFrom?.trim() || undefined;
  const dateTo = parsed.dateTo?.trim() || undefined;
  const sortBy = parsed.sortBy?.trim() || undefined;
  const cursor = parsed.cursor?.trim() || undefined;

  return {
    ...(q !== undefined ? { q } : {}),
    ...(dateFrom !== undefined ? { dateFrom } : {}),
    ...(dateTo !== undefined ? { dateTo } : {}),
    ...(sortBy !== undefined ? { sortBy } : {}),
    sortDir: parsed.sortDir,
    ...(cursor !== undefined ? { cursor } : {}),
    limit: parsed.limit,
    includeFacets: parsed.includeFacets,
  };
}

const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;
const MAX_CURSOR_LENGTH = 2048;

/**
 * Encodes a keyset pagination cursor payload into an opaque base64url string.
 */
export function encodeCursor(
  payload: Record<string, string | number>,
): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Decodes an opaque base64url keyset cursor back into a plain object payload.
 * Returns `null` when the cursor is missing, malformed, or not a JSON object.
 */
export function decodeCursor<T = Record<string, string | number>>(
  cursor: string | undefined,
): T | null {
  if (!cursor || typeof cursor !== 'string') {
    return null;
  }

  const trimmed = cursor.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_CURSOR_LENGTH ||
    !BASE64URL_REGEX.test(trimmed)
  ) {
    return null;
  }

  try {
    const json = Buffer.from(trimmed, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    if (findPrototypePollutionKey(parsed) !== null) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}
