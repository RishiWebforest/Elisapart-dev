// Build step 6, part 4 (docs/plans/time-clock-part4.md, rule T-27, decision 2): the statutory public holidays of a
// hotel's federal state, worked out for any year: fixed days and those that follow Easter. No rows are kept for
// them. Brandenburg (DE-BB) now; a state without rules answers none, and the screens say so.

export type StatutoryHolidayKey =
  | 'new-year'
  | 'good-friday'
  | 'easter-sunday'
  | 'easter-monday'
  | 'labour-day'
  | 'ascension'
  | 'whit-sunday'
  | 'whit-monday'
  | 'german-unity'
  | 'reformation'
  | 'christmas-day'
  | 'boxing-day';

export interface StatutoryHoliday {
  /** YYYY-MM-DD. */
  date: string;
  /** The text key on the screens (`holidays.<key>`). */
  key: StatutoryHolidayKey;
}

/** A rule: a fixed day (month, day) or days after Easter Sunday. */
type Rule = { key: StatutoryHolidayKey; fixed: [number, number] } | { key: StatutoryHolidayKey; easter: number };

const RULES: Readonly<Record<string, readonly Rule[]>> = {
  // Brandenburg's Feiertagsgesetz: Easter Sunday and Whit Sunday are holidays there.
  'DE-BB': [
    { key: 'new-year', fixed: [1, 1] },
    { key: 'good-friday', easter: -2 },
    { key: 'easter-sunday', easter: 0 },
    { key: 'easter-monday', easter: 1 },
    { key: 'labour-day', fixed: [5, 1] },
    { key: 'ascension', easter: 39 },
    { key: 'whit-sunday', easter: 49 },
    { key: 'whit-monday', easter: 50 },
    { key: 'german-unity', fixed: [10, 3] },
    { key: 'reformation', fixed: [10, 31] },
    { key: 'christmas-day', fixed: [12, 25] },
    { key: 'boxing-day', fixed: [12, 26] },
  ],
};

/** Whether the portal knows the holidays of this state (ISO 3166-2, e.g. DE-BB). */
export function hasHolidayRules(region: string | null | undefined): boolean {
  return region != null && region in RULES;
}

/** Easter Sunday of a Gregorian year (the anonymous Gregorian algorithm), as YYYY-MM-DD. */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

function iso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function plusDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** T-27: the state's statutory holidays of one year, in date order; none for a state without rules. */
export function statutoryHolidays(region: string | null | undefined, year: number): StatutoryHoliday[] {
  const rules = region != null ? RULES[region] : undefined;
  if (!rules || !Number.isInteger(year) || year < 1583 || year > 9999) return [];
  const easter = easterSunday(year);
  return rules
    .map((rule) => ({ key: rule.key, date: 'fixed' in rule ? iso(year, rule.fixed[0], rule.fixed[1]) : plusDays(easter, rule.easter) }))
    .sort((x, y) => x.date.localeCompare(y.date));
}

/** The statutory holidays between two days (both included), across years. */
export function statutoryHolidaysBetween(region: string | null | undefined, from: string, to: string): StatutoryHoliday[] {
  const first = Number(from.slice(0, 4));
  const last = Number(to.slice(0, 4));
  const found: StatutoryHoliday[] = [];
  for (let year = first; year <= last; year += 1)
    for (const holiday of statutoryHolidays(region, year)) if (holiday.date >= from && holiday.date <= to) found.push(holiday);
  return found;
}
