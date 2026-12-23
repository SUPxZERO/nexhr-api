import { describe, expect, it } from 'vitest';
import {
  ATTENDANCE_MODES,
  STATUTORY_NIGHT_WORK_WINDOW,
} from './statutory-attendance.constants';
import { AttendanceModeRegistry } from '../attendance-mode.registry';
import { CrossMidnightSplitOtService } from '../sub-modules/cross-midnight-split-ot.service';

describe('Cambodian Labor Law Art. 144 statutory night-work window', () => {
  it('enforces the 22:00-05:00 statutory window', () => {
    expect(STATUTORY_NIGHT_WORK_WINDOW.START_HOUR).toBe(22);
    expect(STATUTORY_NIGHT_WORK_WINDOW.START_MINUTE).toBe(0);
    expect(STATUTORY_NIGHT_WORK_WINDOW.START_TIME).toBe('22:00');
    expect(STATUTORY_NIGHT_WORK_WINDOW.END_HOUR).toBe(5);
    expect(STATUTORY_NIGHT_WORK_WINDOW.END_MINUTE).toBe(0);
    expect(STATUTORY_NIGHT_WORK_WINDOW.END_TIME).toBe('05:00');
    expect(STATUTORY_NIGHT_WORK_WINDOW.WINDOW_DURATION_MINUTES).toBe(420);
  });

  it('classifies minute boundaries accurately for [22:00, 05:00)', () => {
    const splitOt = new CrossMidnightSplitOtService();
    expect(splitOt.isWithinStatutoryNightWindow(21 * 60 + 59)).toBe(false);
    expect(splitOt.isWithinStatutoryNightWindow(22 * 60)).toBe(true);
    expect(splitOt.isWithinStatutoryNightWindow(0)).toBe(true);
    expect(splitOt.isWithinStatutoryNightWindow(4 * 60 + 59)).toBe(true);
    expect(splitOt.isWithinStatutoryNightWindow(5 * 60)).toBe(false);
  });
});

describe('AttendanceModeRegistry', () => {
  it('registers all 8 attendance modes', () => {
    const registry = new AttendanceModeRegistry();
    const modes = registry.listModes();
    const modeKeys = modes.map((entry) => entry.mode);

    expect(ATTENDANCE_MODES).toHaveLength(8);
    expect(modes).toHaveLength(8);
    expect(modeKeys).toEqual([
      'FIXED_SHIFT',
      'MULTI_SEGMENT_SPLIT',
      'CROSS_DAY_CONTINUOUS',
      'OPEN_FLEX_HOURS',
      'SINGLE_SCAN_PRESENCE',
      'N_SCAN_PRESENCE',
      'AUTO_MATCH_SHIFT_POOL',
      'EXEMPT_AUTO_PRESENT',
    ]);
  });

  it('evaluates EXEMPT_AUTO_PRESENT with full-day credit without punches', () => {
    const registry = new AttendanceModeRegistry();
    const result = registry.evaluate({
      mode: 'EXEMPT_AUTO_PRESENT',
      workDate: new Date('2026-12-24T00:00:00.000Z'),
      punches: [],
    });

    expect(result.isComplete).toBe(true);
    expect(result.presenceCreditDays).toBe(1);
  });
});
