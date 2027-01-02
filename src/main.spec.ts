import { describe, expect, it } from 'vitest';
import { CORS_EXPOSED_HEADERS } from './main';

describe('main.ts CORS_EXPOSED_HEADERS (DEF-M09-003)', () => {
  it('exposes WORM audit chain, snapshot frozen hash, ETag, and standard download headers', () => {
    expect(CORS_EXPOSED_HEADERS).toEqual(
      expect.arrayContaining([
        'Content-Disposition',
        'Content-Length',
        'X-Request-Id',
        'X-WORM-Chain-Head',
        'X-Snapshot-Frozen-Hash',
        'ETag',
      ]),
    );
  });
});
