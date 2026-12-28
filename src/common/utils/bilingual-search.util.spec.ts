import { describe, expect, it } from 'vitest';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
  resolveSortField,
} from './bilingual-search.util';

describe('bilingual-search.util', () => {
  describe('normalizeBilingualQuery', () => {
    it('returns undefined for missing, empty, or zero-width-only input', () => {
      expect(normalizeBilingualQuery(undefined)).toBeUndefined();
      expect(normalizeBilingualQuery('')).toBeUndefined();
      expect(normalizeBilingualQuery('   \t\n  ')).toBeUndefined();
      expect(normalizeBilingualQuery('\u200B\u200C\u200D\uFEFF')).toBeUndefined();
    });

    it('applies NFC normalization, strips zero-width/BOM chars, and collapses whitespace', () => {
      const decomposed = 'cafe\u0301';
      const raw = `\uFEFF  ${decomposed}\u200B\t  សុភា\u200C\u200D   ធីតា  `;
      const result = normalizeBilingualQuery(raw);
      expect(result).toBe('café សុភា ធីតា');
      expect(result).toBe(result?.normalize('NFC'));
    });
  });

  describe('resolveSortField', () => {
    const allowlist = {
      name: 'fullName',
      createdAt: 'createdAt',
      salary: 'baseSalary',
    } as const;

    it('maps valid allowlisted sort keys', () => {
      expect(resolveSortField('name', allowlist, 'createdAt')).toBe('fullName');
      expect(resolveSortField('  salary  ', allowlist, 'createdAt')).toBe(
        'baseSalary',
      );
    });

    it('falls back for unknown keys, empty strings, and prototype keys', () => {
      expect(resolveSortField(undefined, allowlist, 'createdAt')).toBe(
        'createdAt',
      );
      expect(resolveSortField('id; DROP TABLE users;--', allowlist, 'createdAt')).toBe(
        'createdAt',
      );
      expect(resolveSortField('__proto__', allowlist, 'createdAt')).toBe(
        'createdAt',
      );
      expect(resolveSortField('constructor', allowlist, 'createdAt')).toBe(
        'createdAt',
      );
      expect(resolveSortField('toString', allowlist, 'createdAt')).toBe(
        'createdAt',
      );
    });
  });

  describe('buildFacetBuckets', () => {
    it('discards nullish/empty values, merges duplicates, and sorts by count desc then value asc', () => {
      const buckets = buildFacetBuckets([
        { value: 'ACTIVE', count: 5 },
        { value: null, count: 3 },
        { value: undefined, count: 2 },
        { value: '   ', count: 1 },
        { value: 'ACTIVE', count: 4 },
        { value: 'INACTIVE', count: 9 },
        { value: 'PENDING', count: 2 },
        { value: 'ARCHIVED', count: 2 },
      ]);

      expect(buckets).toEqual([
        { value: 'ACTIVE', count: 9 },
        { value: 'INACTIVE', count: 9 },
        { value: 'ARCHIVED', count: 2 },
        { value: 'PENDING', count: 2 },
      ]);
    });
  });
});
