// The rule of a recurring task (slice 2e, RC-1, decision D-5): by the calendar, in whole days (Berlin
// days as YYYY-MM-DD; a due time is applied to the day afterwards, so the clock change never moves a
// day). Every N days; every N weeks on chosen weekdays; every N months on a day of the month (a day the
// month does not have is its last day; -1 = the last day); every N years on a date (29 February in a
// year without it: 28 February).
import { AppError } from '../../platform/errors';

export type RecurrenceUnit = 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';

export interface RecurrenceRule {
  every: number;
  unit: RecurrenceUnit;
  /** WEEK: 1 = Monday … 7 = Sunday. */
  weekdays: number[];
  /** MONTH, YEAR: 1–31 or -1 (the last day). */
  monthDay: number | null;
  /** YEAR: 1–12. */
  month: number | null;
  /** The first day the series may fall on. */
  startsOn: string;
  /** The last day it may fall on; null: no end. */
  endsOn: string | null;
}

const DAY = 86_400_000;
const toTime = (day: string) => Date.parse(`${day}T00:00:00Z`);
const toDay = (time: number) => new Date(time).toISOString().slice(0, 10);
export const addDays = (day: string, days: number) => toDay(toTime(day) + days * DAY);
/** ISO weekday of a day: 1 = Monday … 7 = Sunday. */
const weekday = (day: string) => ((new Date(toTime(day)).getUTCDay() + 6) % 7) + 1;
const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, '0');
const dayIn = (year: number, month: number, wanted: number) => {
  const last = lastDayOf(year, month);
  const day = wanted === -1 ? last : Math.min(wanted, last);
  return `${year}-${pad(month)}-${pad(day)}`;
};

const invalid = (field: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, message, [{ field: `recurrence.${field}`, code: 'invalid', message }]);

/** RC-1: a rule that can be followed; `VALIDATION_ERROR` with the field otherwise. */
export function checkRule(rule: RecurrenceRule): RecurrenceRule {
  if (!Number.isInteger(rule.every) || rule.every < 1 || rule.every > 366) throw invalid('every', 'Every 1 to 366.');
  if (!['DAY', 'WEEK', 'MONTH', 'YEAR'].includes(rule.unit)) throw invalid('unit', 'Unknown unit.');
  const weekdays = rule.unit === 'WEEK' ? [...new Set(rule.weekdays)].sort((a, b) => a - b) : [];
  if (rule.unit === 'WEEK' && (weekdays.length === 0 || weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7))) {
    throw invalid('weekdays', 'At least one weekday.');
  }
  const monthDay = rule.unit === 'MONTH' || rule.unit === 'YEAR' ? rule.monthDay : null;
  if (
    (rule.unit === 'MONTH' || rule.unit === 'YEAR') &&
    (monthDay === null || !Number.isInteger(monthDay) || !(monthDay === -1 || (monthDay >= 1 && monthDay <= 31)))
  ) {
    throw invalid('monthDay', 'A day of the month.');
  }
  const month = rule.unit === 'YEAR' ? rule.month : null;
  if (rule.unit === 'YEAR' && (month === null || !Number.isInteger(month) || month < 1 || month > 12)) throw invalid('month', 'A month.');
  if (rule.endsOn && rule.endsOn < rule.startsOn) throw invalid('endsOn', 'The end lies before the start.');
  return { ...rule, weekdays, monthDay, month };
}

/** The first day of the series on or after `from`; null when there is none before its end. */
export function nextOccurrence(rule: RecurrenceRule, from: string): string | null {
  const start = rule.startsOn;
  const first = from > start ? from : start;
  const within = (day: string | null) => (day !== null && (!rule.endsOn || day <= rule.endsOn) ? day : null);
  switch (rule.unit) {
    case 'DAY': {
      const gap = Math.round((toTime(first) - toTime(start)) / DAY);
      const step = Math.ceil(gap / rule.every) * rule.every;
      return within(addDays(start, step));
    }
    case 'WEEK': {
      // Weeks counted from the Monday of the start's week.
      const monday = addDays(start, 1 - weekday(start));
      for (let i = 0; i < 7 * rule.every + 7; i += 1) {
        const day = addDays(first, i);
        const week = Math.floor((toTime(day) - toTime(monday)) / (7 * DAY));
        if (week % rule.every === 0 && rule.weekdays.includes(weekday(day))) return within(day);
      }
      return null;
    }
    case 'MONTH':
    case 'YEAR': {
      const [sy, sm] = start.split('-').map(Number) as [number, number];
      const months = rule.unit === 'MONTH' ? rule.every : rule.every * 12;
      // The first month of the series: the start's month (MONTH) or the rule's month in the start's year.
      let year = sy;
      let month = rule.unit === 'MONTH' ? sm : (rule.month as number);
      if (rule.unit === 'YEAR' && dayIn(year, month, rule.monthDay as number) < start) year += 1;
      for (let i = 0; i < 1200; i += 1) {
        const day = dayIn(year, month, rule.monthDay as number);
        if (day >= first && day >= start) return within(day);
        if (rule.endsOn && day > rule.endsOn) return null;
        month += months;
        while (month > 12) {
          month -= 12;
          year += 1;
        }
      }
      return null;
    }
  }
}
