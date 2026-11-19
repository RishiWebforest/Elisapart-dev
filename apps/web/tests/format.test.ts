// Date-and-time fields hold the hotel's clock time (Berlin), not the browser's.
import { describe, expect, it } from 'vitest';
import { fromFieldValue, toFieldValue } from '../lib/format';

describe('date-and-time fields in hotel time', () => {
  it('reads a field value as Berlin clock time, in winter and in summer', () => {
    expect(fromFieldValue('2026-01-15T09:15').toISOString()).toBe('2026-01-15T08:15:00.000Z');
    expect(fromFieldValue('2026-07-15T09:15').toISOString()).toBe('2026-07-15T07:15:00.000Z');
  });

  it('shows a moment as Berlin clock time', () => {
    expect(toFieldValue(new Date('2026-01-15T08:15:00Z'))).toBe('2026-01-15T09:15');
    expect(toFieldValue(new Date('2026-07-15T22:30:00Z'))).toBe('2026-07-16T00:30');
  });

  it('agrees with itself around the clock changes', () => {
    // 29 March 2026, 03:30 is summer time already; 25 October 2026, 03:30 is winter time again.
    expect(fromFieldValue('2026-03-29T03:30').toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(fromFieldValue('2026-10-25T03:30').toISOString()).toBe('2026-10-25T02:30:00.000Z');
    for (const value of ['2026-03-28T23:59', '2026-03-29T04:00', '2026-10-24T23:59', '2026-10-25T04:00']) {
      expect(toFieldValue(fromFieldValue(value))).toBe(value);
    }
  });
});
