// Date-and-time fields hold the hotel's clock time (Berlin), not the browser's.
import { describe, expect, it } from 'vitest';
import { formatHoursTenths, fromFieldValue, nextClockTime, toFieldValue } from '../lib/format';

describe('EMP-04: a clock time means its next occurrence, hours to one decimal (step 6, part 2)', () => {
  it('is today while still ahead, else tomorrow, in Berlin time whatever the season', () => {
    const winterEvening = new Date('2026-01-15T21:00:00Z'); // 22:00 in Berlin
    expect(nextClockTime('23:30', winterEvening)).toEqual({ at: new Date('2026-01-15T22:30:00Z'), tomorrow: false });
    expect(nextClockTime('00:30', winterEvening)).toEqual({ at: new Date('2026-01-15T23:30:00Z'), tomorrow: true });
    // The same minute is not ahead: tomorrow.
    expect(nextClockTime('22:00', winterEvening).tomorrow).toBe(true);
    const summerMorning = new Date('2026-07-15T07:40:00Z'); // 09:40 in Berlin
    expect(nextClockTime('11:30', summerMorning)).toEqual({ at: new Date('2026-07-15T09:30:00Z'), tomorrow: false });
    // Across the change to winter time (25 October 2026): 01:30 on the 25th is still summer time.
    expect(nextClockTime('01:30', new Date('2026-10-24T21:00:00Z')).at.toISOString()).toBe('2026-10-24T23:30:00.000Z');
  });

  it('writes worked time as hours with one decimal and a comma', () => {
    expect(formatHoursTenths(186)).toBe('3,1');
    expect(formatHoursTenths(0)).toBe('0,0');
    expect(formatHoursTenths(480)).toBe('8,0');
  });
});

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
