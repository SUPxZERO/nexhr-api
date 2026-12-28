import { describe, expect, it } from 'vitest';
import {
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

    it('returns null for missing, malformed, non-object, or oversized cursors', () => {
      expect(decodeCursor(undefined)).toBeNull();
      expect(decodeCursor('')).toBeNull();
      expect(decodeCursor('not!base64url')).toBeNull();
      expect(decodeCursor(Buffer.from('[1,2,3]').toString('base64url'))).toBeNull();
      expect(decodeCursor(Buffer.from('null').toString('base64url'))).toBeNull();
      expect(decodeCursor(Buffer.from('not-json').toString('base64url'))).toBeNull();
      expect(decodeCursor('a'.repeat(2049))).toBeNull();
    });
  });

  describe('parseListQuery', () => {
    it('enforces strict limit bounds 1..200 and defaults to 25', () => {
      expect(parseListQuery({}).limit).toBe(25);
      expect(parseListQuery({ limit: '1' }).limit).toBe(1);
      expect(parseListQuery({ limit: '200' }).limit).toBe(200);
      expect(() => parseListQuery({ limit: '0' })).toThrow();
      expect(() => parseListQuery({ limit: '201' })).toThrow();
      expect(() => parseListQuery({ limit: '-5' })).toThrow();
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
