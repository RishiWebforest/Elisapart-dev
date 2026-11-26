// Rule DT-1 (MGMT-23): what a person types into a date or time field, read the same way in every
// language and browser. A date is DD.MM.YYYY, a time HH:MM in 24-hour form. The field's value is the
// stored form (YYYY-MM-DD, HH:mm) once the text is a real date or time, and the text as typed until
// then: the form sends what it holds, and the server refuses anything that is not a date.

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

/** A real calendar day (no 31.02.) as YYYY-MM-DD, or null. */
function dayOf(year: number, month: number, date: number): string | null {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || date < 1) return null;
  const made = new Date(Date.UTC(year, month - 1, date));
  return made.getUTCMonth() === month - 1 && made.getUTCDate() === date ? `${pad(year, 4)}-${pad(month)}-${pad(date)}` : null;
}

export const isDay = (value: string): boolean => {
  const match = ISO_DAY.exec(value);
  return match !== null && dayOf(Number(match[1]), Number(match[2]), Number(match[3])) === value;
};
export const isClock = (value: string): boolean => CLOCK.test(value);

/** YYYY-MM-DD as DD.MM.YYYY; anything else (text still being typed) as it is. */
export const dayText = (value: string): string => (isDay(value) ? value.split('-').reverse().join('.') : value);

/**
 * The day a typed text means, or null. While typing (`done` false) only a complete DD.MM.YYYY counts,
 * so "05.03.20" is not taken for the year 20. On leaving the field also "5.3.27", "050327" and
 * "05032027": a two-digit year is this century.
 */
export function parseDay(text: string, done: boolean): string | null {
  const typed = text.trim();
  const full = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(typed);
  if (full) return dayOf(Number(full[3]), Number(full[2]), Number(full[1]));
  if (!done) return null;
  const short = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/.exec(typed) ?? /^(\d{2})(\d{2})(\d{2}|\d{4})$/.exec(typed);
  if (!short) return null;
  const year = Number(short[3]);
  return dayOf(year < 100 ? 2000 + year : year, Number(short[2]), Number(short[1]));
}

/** The clock time a typed text means, or null. On leaving the field also "9", "930", "9.30" and "9:5". */
export function parseClock(text: string, done: boolean): string | null {
  const typed = text.trim();
  if (CLOCK.test(typed)) return typed;
  if (!done) return null;
  const parts = /^(\d{1,2})[:.,h ]?(\d{2})?$/.exec(typed) ?? /^(\d{1,2})[:.](\d)$/.exec(typed);
  if (!parts) return null;
  const hours = Number(parts[1]);
  const minutes = Number(parts[2] ?? 0);
  return hours <= 23 && minutes <= 59 ? `${pad(hours)}:${pad(minutes)}` : null;
}

/** A day moved by whole months, on the first of the month (for the calendar's month in view). */
export function monthOf(day: string, shift = 0): string {
  const [year, month] = day.split('-').map(Number) as [number, number];
  const made = new Date(Date.UTC(year, month - 1 + shift, 1));
  return made.toISOString().slice(0, 10);
}

/** A day moved by whole days. */
export function addDays(day: string, shift: number): string {
  const made = new Date(`${day}T00:00:00Z`);
  made.setUTCDate(made.getUTCDate() + shift);
  return made.toISOString().slice(0, 10);
}

/** The six weeks a month's grid shows, Monday first: 42 days from the Monday on or before the first. */
export function monthGrid(month: string): string[] {
  const first = new Date(`${monthOf(month)}T00:00:00Z`);
  const start = addDays(monthOf(month), -((first.getUTCDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

/** A day and a time as one field value (YYYY-MM-DDTHH:mm), or null while either is missing or not real. */
export const momentValue = (day: string, time: string): string | null => (isDay(day) && isClock(time) ? `${day}T${time}` : null);
