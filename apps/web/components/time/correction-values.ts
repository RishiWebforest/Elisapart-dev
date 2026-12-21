// Step 6, part 3 (slice 3d-1): how a correction's values read and how a typed clock time becomes a moment. A value is
// the service's JSON: `{ at }` (one entry), `{ startAt, endAt }` (a pause), `{ startAt, endAt, pauses }` (a day), `{}`.
import { clockTimeExists, formatTime, fromFieldValue, todayInBerlin } from '@/lib/format';

type Value = { at?: string; startAt?: string; endAt?: string | null; pauses?: { startAt: string; endAt: string | null }[] };

export const clock = (value: Date | string | null | undefined) => (value ? formatTime(new Date(value)) : '…');

/** Review 11 F-05 (D-4): the hotel day of a moment, the day a typed time is built on (else the fallback day). */
export const dayOfMoment = (value: Date | string | null | undefined, fallback: string) =>
  value ? todayInBerlin(new Date(value)) : fallback;

/** Review 11 F-04 (R-3): a time, with its date ("07:00 (11.02.)") where it is not on the work day. */
export function clockOn(value: Date | string | null | undefined, workDate?: string): string {
  const time = clock(value);
  if (!value || !workDate) return time;
  const day = todayInBerlin(new Date(value));
  return day === workDate ? time : `${time} (${day.slice(8, 10)}.${day.slice(5, 7)}.)`;
}

/** "14:35", "12:00–12:30", "06:00–14:00 · Pause 10:00–10:30", or "—" for nothing; with the date off the work day. */
export function valueText(raw: unknown, pauseWord: string, workDate?: string): string {
  if (raw === null || raw === undefined || typeof raw !== 'object') return '—';
  const v = raw as Value;
  const at = (value: string | null | undefined) => clockOn(value, workDate);
  if (v.at) return at(v.at);
  if (v.startAt) {
    const span = `${at(v.startAt)}–${at(v.endAt)}`;
    const pauses = (v.pauses ?? []).map((p) => `${pauseWord} ${at(p.startAt)}–${at(p.endAt)}`);
    return [span, ...pauses].join(' · ');
  }
  return '—';
}

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The moment a clock time on the work day means, in hotel time. A time before `notBefore` (an end or a pause of a
 * session that began the evening before midnight) is the next day's. Null: not a time, or one the clock skips.
 */
export function momentOn(day: string, hhmm: string, notBefore?: Date | string | null): Date | null {
  if (!HHMM.test(hhmm)) return null;
  const on = (d: string) => (clockTimeExists(`${d}T${hhmm}`) ? fromFieldValue(`${d}T${hhmm}`) : null);
  const first = on(day);
  if (!first || !notBefore || first.getTime() >= new Date(notBefore).getTime()) return first;
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return on(next);
}
