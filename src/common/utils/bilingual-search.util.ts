/**
 * Pure bilingual search, sort-allowlist, and facet bucket helpers.
 * Layer-safe: no database, HTTP framework, or ORM imports.
 */

const ZERO_WIDTH_AND_BOM_REGEX = /[\u200B-\u200D\uFEFF]/g;
const WHITESPACE_COLLAPSE_REGEX = /\s+/g;

/**
 * Normalizes a bilingual (Khmer / English) search query:
 * 1. Unicode NFC normalization
 * 2. Strips zero-width characters (ZWSP, ZWNJ, ZWJ) and BOM
 * 3. Collapses consecutive whitespace and trims
 *
 * Returns `undefined` when the normalized result is empty.
 */
export function normalizeBilingualQuery(raw?: string): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }

  const normalized = raw
    .normalize('NFC')
    .replace(ZERO_WIDTH_AND_BOM_REGEX, '')
    .replace(WHITESPACE_COLLAPSE_REGEX, ' ')
    .trim();

  return normalized.length > 0 ? normalized : undefined;
}

/**
 * Resolves a client-supplied `sortBy` key against an explicit allowlist map.
 * Uses `Object.prototype.hasOwnProperty` to prevent prototype key injection
 * and guarantees dynamic ORDER BY clauses only receive allowlisted columns.
 */
export function resolveSortField<T extends string>(
  sortBy: string | undefined,
  allowlist: Record<string, T>,
  fallback: T,
): T {
  if (!sortBy) {
    return fallback;
  }

  const key = sortBy.trim();
  if (key.length > 0 && Object.prototype.hasOwnProperty.call(allowlist, key)) {
    return allowlist[key];
  }

  return fallback;
}

/**
 * Normalizes raw grouped facet counts by discarding empty/nullish keys,
 * summing duplicate values, and ordering deterministically by count descending
 * then value ascending.
 */
export function buildFacetBuckets(
  rows: Array<{ value: string | null | undefined; count: number }>,
): Array<{ value: string; count: number }> {
  const counts = new Map<string, number>();

  for (const row of rows) {
    if (typeof row.value !== 'string') {
      continue;
    }
    const key = row.value.trim();
    if (!key) {
      continue;
    }
    const increment = Number.isFinite(row.count) && row.count > 0 ? row.count : 0;
    counts.set(key, (counts.get(key) ?? 0) + increment);
  }

  return Array.from(counts.entries())
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}
