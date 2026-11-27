// Slice 2e (RC-1, decision D-5): the calendar rule of a recurring task, day by day: month ends, the last
// day, leap years, weeks, the end of a series. Whole Berlin days, so the clock changes move nothing.
import { describe, expect, it } from 'vitest';
import { AppError } from '../../src';
import { checkRule, nextOccurrence, type RecurrenceRule } from '../../src/modules/tasks/recurrence';

const rule = (partial: Partial<RecurrenceRule>): RecurrenceRule =>
  checkRule({ every: 1, unit: 'DAY', weekdays: [], monthDay: null, month: null, startsOn: '2026-01-01', endsOn: null, ...partial });

/** The first n occurrences from the start. */
function series(r: RecurrenceRule, n: number): string[] {
  const days: string[] = [];
  let from = r.startsOn;
  for (let i = 0; i < n; i += 1) {
    const day = nextOccurrence(r, from);
    if (!day) break;
    days.push(day);
    from = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  }
  return days;
}

describe('the calendar rule (RC-1)', () => {
  it('every N days, across the clock change in March', () => {
    expect(series(rule({ every: 3, startsOn: '2026-03-27' }), 4)).toEqual(['2026-03-27', '2026-03-30', '2026-04-02', '2026-04-05']);
    expect(nextOccurrence(rule({ every: 3, startsOn: '2026-03-27' }), '2026-03-28')).toBe('2026-03-30');
  });

  it('weeks on chosen weekdays; every second week counted from the start’s week', () => {
    // 2026-11-30 is a Monday.
    expect(series(rule({ unit: 'WEEK', weekdays: [1, 4], startsOn: '2026-11-30' }), 4)).toEqual([
      '2026-11-30',
      '2026-12-03',
      '2026-12-07',
      '2026-12-10',
    ]);
    expect(series(rule({ unit: 'WEEK', every: 2, weekdays: [1], startsOn: '2026-12-02' }), 3)).toEqual([
      '2026-12-14',
      '2026-12-28',
      '2027-01-11',
    ]);
  });

  it('months on a day; a day the month lacks is its last; -1 is always the last', () => {
    expect(series(rule({ unit: 'MONTH', monthDay: 5, startsOn: '2026-01-10' }), 3)).toEqual(['2026-02-05', '2026-03-05', '2026-04-05']);
    expect(series(rule({ unit: 'MONTH', monthDay: 31, startsOn: '2026-01-01' }), 4)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ]);
    expect(series(rule({ unit: 'MONTH', monthDay: -1, startsOn: '2028-01-15' }), 3)).toEqual(['2028-01-31', '2028-02-29', '2028-03-31']);
    expect(series(rule({ unit: 'MONTH', every: 3, monthDay: 15, startsOn: '2026-01-01' }), 3)).toEqual([
      '2026-01-15',
      '2026-04-15',
      '2026-07-15',
    ]);
  });

  it('years on a date; 29 February in a year without it is the 28th', () => {
    expect(series(rule({ unit: 'YEAR', month: 3, monthDay: 31, startsOn: '2026-04-01' }), 2)).toEqual(['2027-03-31', '2028-03-31']);
    expect(series(rule({ unit: 'YEAR', month: 2, monthDay: 29, startsOn: '2027-01-01' }), 3)).toEqual([
      '2027-02-28',
      '2028-02-29',
      '2029-02-28',
    ]);
  });

  it('the end: nothing after it', () => {
    expect(series(rule({ unit: 'MONTH', monthDay: 5, startsOn: '2026-01-01', endsOn: '2026-03-04' }), 5)).toEqual([
      '2026-01-05',
      '2026-02-05',
    ]);
    expect(nextOccurrence(rule({ startsOn: '2026-01-01', endsOn: '2026-01-02' }), '2026-01-03')).toBeNull();
  });

  it('refuses what cannot be followed', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
        return 'ok';
      } catch (error) {
        return error instanceof AppError ? `${error.code}:${error.details?.[0]?.field}` : 'other';
      }
    };
    expect(code(() => rule({ unit: 'WEEK', weekdays: [] }))).toBe('VALIDATION_ERROR:recurrence.weekdays');
    expect(code(() => rule({ unit: 'MONTH', monthDay: 0 }))).toBe('VALIDATION_ERROR:recurrence.monthDay');
    expect(code(() => rule({ unit: 'YEAR', monthDay: 5, month: 13 }))).toBe('VALIDATION_ERROR:recurrence.month');
    expect(code(() => rule({ every: 0 }))).toBe('VALIDATION_ERROR:recurrence.every');
    expect(code(() => rule({ endsOn: '2025-12-31' }))).toBe('VALIDATION_ERROR:recurrence.endsOn');
  });
});
