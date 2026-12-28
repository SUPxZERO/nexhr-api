import { describe, expect, it } from 'vitest';
import { ExtendedEmployeeAssetsService } from './extended-employee-assets.service';

describe('ExtendedEmployeeAssetsService', () => {
  it('returns frozen immutable capability entries synced with the 16-sprint master plan', () => {
    const service = new ExtendedEmployeeAssetsService();
    const capabilities = service.listCapabilities();

    expect(Object.isFrozen(capabilities)).toBe(true);
    for (const cap of capabilities) {
      expect(Object.isFrozen(cap)).toBe(true);
    }

    expect(capabilities.map((c) => c.code)).toEqual([
      'EXT-01',
      'EXT-02',
      'EXT-03',
      'EXT-04',
      'EXT-05',
      'EXT-06',
      'EXT-07',
      'EXT-08',
      'ENG-02',
    ]);
  });
});
