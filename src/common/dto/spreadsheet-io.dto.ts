import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { z } from 'zod';

/**
 * Supported tabular export/template formats across NEXHR endpoints.
 * Executive styled `.xlsx` is the primary default; `.csv` remains supported as a fallback.
 */
export const SPREADSHEET_FORMATS = ['xlsx', 'csv'] as const;

export type SpreadsheetFormat = (typeof SPREADSHEET_FORMATS)[number];

/**
 * Maximum base64 payload string length (14 MiB), comfortably holding up to a 10 MiB decoded `.xlsx` file.
 */
export const MAX_SPREADSHEET_BASE64_LENGTH = 14 * 1024 * 1024;

/**
 * Maximum UTF-8 CSV text payload length (10 MiB) for legacy/fallback text import callers.
 */
export const MAX_SPREADSHEET_CSV_TEXT_LENGTH = 10 * 1024 * 1024;

/**
 * Maximum original filename length recorded for spreadsheet format detection.
 */
export const MAX_SPREADSHEET_FILENAME_LENGTH = 255;

function normalizeOptionalFormat(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed.length === 0 ? undefined : trimmed;
  }
  return value;
}

/**
 * Shared query DTO for export and template download endpoints supporting `?format=xlsx|csv`.
 */
export class SpreadsheetFormatQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => normalizeOptionalFormat(value))
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;
}

/**
 * Shared request DTO for bulk spreadsheet import endpoints accepting `.xlsx` (base64) or `.csv` (base64 / text).
 * Strictly bounded and Swagger-typed (zero bare `Object` properties).
 */
export class SpreadsheetImportRequestDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SPREADSHEET_BASE64_LENGTH,
    description:
      'Base64-encoded .xlsx (recommended) or .csv file payload (max 10 MB decoded / 14 MB base64).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SPREADSHEET_BASE64_LENGTH)
  fileBase64?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SPREADSHEET_FILENAME_LENGTH,
    description:
      'Original uploaded filename (.xlsx or .csv) used for extension validation and format detection.',
    example: 'nexhr-import-template.xlsx',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SPREADSHEET_FILENAME_LENGTH)
  fileName?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SPREADSHEET_CSV_TEXT_LENGTH,
    description:
      'UTF-8 CSV text fallback payload for backward-compatible CSV import callers.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SPREADSHEET_CSV_TEXT_LENGTH)
  csvText?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'When true, validates and returns a dry-run row preview without persisting changes.',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

/**
 * Strict Zod schema matching `SpreadsheetFormatQueryDto` for Zod-validated controllers.
 */
export const spreadsheetFormatQuerySchema = z
  .object({
    format: z
      .preprocess(
        (raw) => normalizeOptionalFormat(raw),
        z.enum(SPREADSHEET_FORMATS).optional(),
      )
      .optional(),
  })
  .strict();

export type SpreadsheetFormatQueryInput = z.output<
  typeof spreadsheetFormatQuerySchema
>;

/**
 * Extensible strict Zod object schema matching `SpreadsheetImportRequestDto`.
 * Module DTOs can call `.extend(...)` on this base schema before applying payload refinements.
 */
export const spreadsheetImportBaseSchema = z
  .object({
    fileBase64: z.string().max(MAX_SPREADSHEET_BASE64_LENGTH).optional(),
    fileName: z.string().max(MAX_SPREADSHEET_FILENAME_LENGTH).optional(),
    csvText: z
      .string()
      .max(MAX_SPREADSHEET_CSV_TEXT_LENGTH)
      .refine(
        (val) =>
          Buffer.byteLength(val, 'utf8') <= MAX_SPREADSHEET_CSV_TEXT_LENGTH,
        `CSV payload cannot exceed ${MAX_SPREADSHEET_CSV_TEXT_LENGTH} UTF-8 bytes.`,
      )
      .optional(),
    dryRun: z.boolean().optional(),
  })
  .strict();

/**
 * Strict Zod schema enforcing that at least one of `fileBase64` or `csvText` is provided.
 */
export const spreadsheetImportRequestSchema =
  spreadsheetImportBaseSchema.refine(
    (input) =>
      (typeof input.fileBase64 === 'string' &&
        input.fileBase64.trim().length > 0) ||
      (typeof input.csvText === 'string' && input.csvText.trim().length > 0),
    {
      message: 'Either fileBase64 or csvText must be provided.',
    },
  );

export type SpreadsheetImportRequestInput = z.output<
  typeof spreadsheetImportRequestSchema
>;
