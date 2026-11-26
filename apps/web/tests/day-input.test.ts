// Rule DT-1 (U-11): what a typed date or time means, the same in every language and browser.
import { describe, expect, it } from 'vitest';
import { addDays, dayText, isClock, isDay, momentValue, monthGrid, monthOf, parseClock, parseDay } from '../lib/day-input';

describe('typed dates (DD.MM.YYYY)', () => {
  it('a complete date counts at once; shorter forms only when the field is left', () => {
    expect(parseDay('05.03.2027', false)).toBe('2027-03-05');
    expect(parseDay('5.3.2027', false)).toBe('2027-03-05');
    // Still typing the year: not the year 20.
    expect(parseDay('05.03.20', false)).toBeNull();
    expect(parseDay('05.03.27', true)).toBe('2027-03-05');
    expect(parseDay('050327', true)).toBe('2027-03-05');
    expect(parseDay('05032027', true)).toBe('2027-03-05');
    expect(parseDay('5/3/2027', true)).toBe('2027-03-05');
    expect(parseDay(' 05.03.2027 ', true)).toBe('2027-03-05');
  });

  it('a day that is not in the calendar is no date; the American order is never guessed', () => {
    for (const text of ['31.02.2027', '29.02.2027', '00.01.2027', '32.01.2027', '01.13.2027', '03/25/2027', 'morgen', '', '2027-03-05'])
      expect(parseDay(text, true), text).toBeNull();
    expect(parseDay('29.02.2028', true)).toBe('2028-02-29');
  });

  it('a stored day is shown as DD.MM.YYYY; text that is no date stays as typed', () => {
    expect(dayText('2027-03-05')).toBe('05.03.2027');
    expect(dayText('5.3.')).toBe('5.3.');
    expect(isDay('2027-02-30')).toBe(false);
    expect(isDay('2027-02-28')).toBe(true);
  });
});

describe('typed times (HH:MM, 24 hours)', () => {
  it('a complete time counts at once; shorter forms when the field is left', () => {
    expect(parseClock('14:30', false)).toBe('14:30');
    expect(parseClock('9', false)).toBeNull();
    expect(parseClock('9', true)).toBe('09:00');
    expect(parseClock('930', true)).toBe('09:30');
    expect(parseClock('9.30', true)).toBe('09:30');
    expect(parseClock('9:5', true)).toBe('09:05');
    expect(parseClock('0:00', true)).toBe('00:00');
  });

  it('there is no 24:00, no minute 60 and no afternoon sign', () => {
    for (const text of ['24:00', '12:60', '2:30 PM', '2pm', 'halb drei', '']) expect(parseClock(text, true), text).toBeNull();
    expect(isClock('23:59')).toBe(true);
    expect(isClock('7:30')).toBe(false);
  });

  it('a day and a time are one value only when both are real', () => {
    expect(momentValue('2027-03-05', '09:30')).toBe('2027-03-05T09:30');
    expect(momentValue('05.03.', '09:30')).toBeNull();
    expect(momentValue('2027-03-05', '9')).toBeNull();
  });
});

describe('the month a calendar shows', () => {
  it('six weeks from the Monday on or before the first', () => {
    const march = monthGrid('2027-03-17');
    expect(march).toHaveLength(42);
    expect(march[0]).toBe('2027-03-01'); // a Monday
    const august = monthGrid('2027-08-01'); // the first is a Sunday
    expect(august[0]).toBe('2027-07-26');
    expect(august[6]).toBe('2027-08-01');
  });

  it('months and days are counted on the calendar', () => {
    expect(monthOf('2027-01-31', 1)).toBe('2027-02-01');
    expect(monthOf('2027-01-15', -1)).toBe('2026-12-01');
    expect(addDays('2027-03-28', 1)).toBe('2027-03-29');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
});
