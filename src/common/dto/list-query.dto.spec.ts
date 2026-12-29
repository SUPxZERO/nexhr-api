import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';
import {
  ListQueryDto,
  SortDirection,
  decodeCursor,
  encodeCursor,
  parseListQuery,
} from './list-query.dto';

describe('list-query.dto', () => {
  describe('encodeCursor / decodeCursor', () => {
    it('round-trips a valid cursor payload', () => {
      const encoded = encodeCursor({ id: 'emp_123', createdAt: 1700000000 });
      expect(decodeCursor(encoded)).toEqual({
        id: 'emp_123',
        createdAt: 1700000000,
      });
    });

    it('returns null for missing, malformed, non-object, prototype-polluted, or oversized cursors', () => {
      expect(decodeCursor(undefined)).toBeNull();
      expect(decodeCursor('')).toBeNull();
      expect(decodeCursor('not!base64url')).toBeNull();
      expect(decodeCursor(Buffer.from('[1,2,3]').toString('base64url'))).toBeNull();
      expect(decodeCursor(Buffer.from('null').toString('base64url'))).toBeNull();
      expect(decodeCursor(Buffer.from('not-json').toString('base64url'))).toBeNull();
      expect(
        decodeCursor(
          Buffer.from('{"__proto__":{"isAdmin":true}}').toString('base64url'),
        ),
      ).toBeNull();
      expect(
        decodeCursor(
          Buffer.from('{"constructor":{"prototype":{"x":1}}}').toString('base64url'),
        ),
      ).toBeNull();
      expect(decodeCursor('a'.repeat(2049))).toBeNull();
    });
  });

  describe('ListQueryDto class-transformer hardening', () => {
    it('parses includeFacets="false" as false even when enableImplicitConversion is true', () => {
      const dtoFalse = plainToInstance(
        ListQueryDto,
        { includeFacets: 'false', limit: '50' },
        { enableImplicitConversion: true },
      );
      expect(dtoFalse.includeFacets).toBe(false);
      expect(dtoFalse.limit).toBe(50);

      const dtoTrue = plainToInstance(
        ListQueryDto,
        { includeFacets: 'true' },
        { enableImplicitConversion: true },
      );
      expect(dtoTrue.includeFacets).toBe(true);
    });
  });

  describe('parseListQuery', () => {
    it('enforces strict limit bounds 1..200 with BadRequestException and defaults to 25', () => {
      expect(parseListQuery({}).limit).toBe(25);
      expect(parseListQuery({ limit: '1' }).limit).toBe(1);
      expect(parseListQuery({ limit: '200' }).limit).toBe(200);
      expect(() => parseListQuery({ limit: '0' })).toThrow(BadRequestException);
      expect(() => parseListQuery({ limit: '201' })).toThrow(BadRequestException);
      expect(() => parseListQuery({ limit: '-5' })).toThrow(BadRequestException);
      expect(() => parseListQuery({ q: 'a'.repeat(501) })).toThrow(
        BadRequestException,
      );
    });

    it('normalizes legacy aliases and bilingual search queries', () => {
      const parsed = parseListQuery({
        search: '\uFEFFសុ\u200Bភា  ',
        fromDate: '2026-01-01',
        toDate: '2026-01-31',
        sortDir: 'ASC',
        includeFacets: 'true',
      });
      expect(parsed).toEqual({
        q: 'សុភា',
        dateFrom: '2026-01-01',
        dateTo: '2026-01-31',
        sortDir: SortDirection.ASC,
        limit: 25,
        includeFacets: true,
      });
    });
  });
});
