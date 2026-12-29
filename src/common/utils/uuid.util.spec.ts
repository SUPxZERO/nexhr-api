import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  OptionalUuidPipe,
  StrictUuidPipe,
  assertUuid,
  assertUuidArray,
  isValidUuid,
  parseOptionalUuid,
} from './uuid.util';

const VALID_V4 = '550e8400-e29b-41d4-a716-446655440000';
const VALID_V7 = '018f4b20-9c2a-7000-8000-000000000001';
const VALID_SEED = '00000000-0000-0000-0000-000000000001';

describe('uuid.util', () => {
  it('validates strict UUID strings and rejects malformed or whitespace-padded inputs', () => {
    expect(isValidUuid(VALID_V4)).toBe(true);
    expect(isValidUuid(VALID_V7)).toBe(true);
    expect(isValidUuid(VALID_SEED)).toBe(true);

    expect(isValidUuid('')).toBe(false);
    expect(isValidUuid('not-a-uuid')).toBe(false);
    expect(isValidUuid(` ${VALID_V4} `)).toBe(false);
    expect(isValidUuid(`${VALID_V4}' OR '1'='1`)).toBe(false);
    expect(isValidUuid(12345)).toBe(false);
    expect(isValidUuid(null)).toBe(false);
  });

  it('assertUuid returns valid UUID and throws RFC 9457 BadRequestException on invalid input', () => {
    expect(assertUuid(VALID_V4, 'employeeId')).toBe(VALID_V4);
    expect(() => assertUuid('bad-id', 'employeeId')).toThrow(BadRequestException);
  });

  it('parseOptionalUuid handles omitted/blank query params and rejects invalid non-empty values', () => {
    expect(parseOptionalUuid(undefined, 'branchId')).toBeUndefined();
    expect(parseOptionalUuid(null, 'branchId')).toBeUndefined();
    expect(parseOptionalUuid('', 'branchId')).toBeUndefined();
    expect(parseOptionalUuid('   ', 'branchId')).toBeUndefined();
    expect(parseOptionalUuid(` ${VALID_V4} `, 'branchId')).toBe(VALID_V4);
    expect(() => parseOptionalUuid('invalid-branch', 'branchId')).toThrow(
      BadRequestException,
    );
    expect(() => parseOptionalUuid(123, 'branchId')).toThrow(
      BadRequestException,
    );
  });

  it('assertUuidArray enforces bounds, format, and case-insensitive uniqueness', () => {
    expect(assertUuidArray([VALID_V4, VALID_V7])).toEqual([VALID_V4, VALID_V7]);
    expect(() => assertUuidArray([])).toThrow(BadRequestException);
    expect(() =>
      assertUuidArray([VALID_V4, VALID_V4.toUpperCase()]),
    ).toThrow(BadRequestException);
    expect(() =>
      assertUuidArray([VALID_V4, 'bad']),
    ).toThrow(BadRequestException);
    expect(() =>
      assertUuidArray([VALID_V4, VALID_V7], 'ids', { max: 1 }),
    ).toThrow(BadRequestException);
  });

  it('StrictUuidPipe and OptionalUuidPipe enforce strict UUID parsing in NestJS handlers', () => {
    const strictPipe = new StrictUuidPipe('employeeId');
    expect(strictPipe.transform(VALID_V4)).toBe(VALID_V4);
    expect(() => strictPipe.transform('invalid')).toThrow(BadRequestException);

    const optPipe = new OptionalUuidPipe('branchId');
    expect(optPipe.transform(undefined)).toBeUndefined();
    expect(optPipe.transform('')).toBeUndefined();
    expect(optPipe.transform(VALID_V4)).toBe(VALID_V4);
    expect(() => optPipe.transform('bad')).toThrow(BadRequestException);
  });
});
