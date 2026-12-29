import {
  BadRequestException,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Strict UUID format check (accepts RFC 4122 / UUIDv4 / UUIDv7 / Postgres UUIDs).
 * Rejects leading/trailing whitespace and non-string inputs.
 */
export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

/**
 * Validates that `value` is a strict UUID string or throws RFC 9457 400 Bad Request.
 */
export function assertUuid(value: unknown, fieldName = 'id'): string {
  if (!isValidUuid(value)) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-parameter',
      title: 'Bad Request',
      detail: `${fieldName} must be a valid UUID.`,
      errors: [
        {
          field: fieldName,
          code: 'INVALID_UUID',
          message: `${fieldName} must be a valid UUID.`,
        },
      ],
    });
  }
  return value;
}

/**
 * Validates an optional query/filter UUID parameter.
 * Returns `undefined` when omitted or blank; throws RFC 9457 400 for malformed values.
 */
export function parseOptionalUuid(
  value: unknown,
  fieldName = 'id',
): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-parameter',
      title: 'Bad Request',
      detail: `${fieldName} must be a valid UUID.`,
      errors: [
        {
          field: fieldName,
          code: 'INVALID_UUID',
          message: `${fieldName} must be a valid UUID.`,
        },
      ],
    });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return assertUuid(trimmed, fieldName);
}

export interface AssertUuidArrayOptions {
  min?: number;
  max?: number;
  unique?: boolean;
}

/**
 * Validates a bounded list of UUIDs (e.g. bulk action target IDs).
 */
export function assertUuidArray(
  values: unknown,
  fieldName = 'ids',
  opts: AssertUuidArrayOptions = {},
): string[] {
  const min = opts.min ?? 1;
  const max = opts.max ?? 200;
  const unique = opts.unique ?? true;

  if (!Array.isArray(values)) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-parameter',
      title: 'Bad Request',
      detail: `${fieldName} must be an array of valid UUIDs.`,
      errors: [
        {
          field: fieldName,
          code: 'INVALID_UUID_ARRAY',
          message: `${fieldName} must be an array of valid UUIDs.`,
        },
      ],
    });
  }

  if (values.length < min || values.length > max) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-parameter',
      title: 'Bad Request',
      detail: `${fieldName} must contain between ${min} and ${max} items.`,
      errors: [
        {
          field: fieldName,
          code: 'OUT_OF_RANGE',
          message: `${fieldName} must contain between ${min} and ${max} items.`,
        },
      ],
    });
  }

  const seen = new Set<string>();
  const validated: string[] = [];

  for (let i = 0; i < values.length; i += 1) {
    const id = assertUuid(values[i], `${fieldName}[${i}]`);
    if (unique) {
      const normalized = id.toLowerCase();
      if (seen.has(normalized)) {
        throw new BadRequestException({
          type: 'https://docs.nexhr.io/problems/invalid-parameter',
          title: 'Bad Request',
          detail: `${fieldName} must not contain duplicate UUIDs.`,
          errors: [
            {
              field: `${fieldName}[${i}]`,
              code: 'DUPLICATE_UUID',
              message: `Duplicate UUID "${id}" at index ${i}.`,
            },
          ],
        });
      }
      seen.add(normalized);
    }
    validated.push(id);
  }

  return validated;
}

/**
 * NestJS pipe enforcing strict UUID format on route/query parameters.
 * Usage: `@Param('id', StrictUuidPipe)` or `@Param('employeeId', new StrictUuidPipe('employeeId'))`
 */
@Injectable()
export class StrictUuidPipe implements PipeTransform<unknown, string> {
  constructor(private readonly fieldName = 'id') {}

  transform(value: unknown): string {
    return assertUuid(value, this.fieldName);
  }
}

/**
 * NestJS pipe enforcing strict UUID format on optional query parameters.
 * Usage: `@Query('branchId', new OptionalUuidPipe('branchId'))`
 */
@Injectable()
export class OptionalUuidPipe
  implements PipeTransform<unknown, string | undefined>
{
  constructor(private readonly fieldName = 'id') {}

  transform(value: unknown): string | undefined {
    return parseOptionalUuid(value, this.fieldName);
  }
}
