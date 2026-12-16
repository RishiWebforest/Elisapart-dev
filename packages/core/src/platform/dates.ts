// Calendar dates as people in the hotels see them: Europe/Berlin, whatever the server's time zone.

export const BUSINESS_TIME_ZONE = 'Europe/Berlin';

/** The Berlin calendar date of an instant, as YYYY-MM-DD. */
export function berlinDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE }).format(at);
}

/** A YYYY-MM-DD date as the Date Prisma stores in a `date` column (midnight UTC of that day). */
export function dateOnly(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** A `date` column value back to YYYY-MM-DD. */
export function dayOf(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Minutes Berlin is ahead of UTC at an instant (60 in winter, 120 in summer). */
function berlinOffsetMinutes(at: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: BUSINESS_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((wall - at.getTime()) / 60_000);
}

/** The instant a Berlin calendar day (YYYY-MM-DD) begins. */
export function berlinDayStart(day: string): Date {
  const midnightUtc = dateOnly(day).getTime();
  // The offset at local midnight: try the offset of the UTC guess, then correct once (change-over days).
  const first = new Date(midnightUtc - berlinOffsetMinutes(new Date(midnightUtc)) * 60_000);
  return new Date(midnightUtc - berlinOffsetMinutes(first) * 60_000);
}

/** The day after a YYYY-MM-DD day. */
export function nextDay(day: string): string {
  return dayOf(new Date(dateOnly(day).getTime() + 86_400_000));
}

/** The instant a Berlin calendar day ends (the start of the next one): the exclusive end of "valid until <day>". */
export function berlinDayEnd(day: string): Date {
  return berlinDayStart(nextDay(day));
}

/**
 * The instant a Berlin clock shows `time` (HH:mm) on a calendar day (YYYY-MM-DD). A time the clock shows twice (02:00
 * to 02:59 on the last Sunday of October) is its first occurrence, in summer time (rule DT-1; review 09, F-05,
 * decision 6). A time the clock jumps over (the last Sunday of March) has no instant: the answer then shows another
 * time, which is how callers tell (`berlinTime(berlinDayTime(day, time)) !== time`).
 */
export function berlinDayTime(day: string, time: string): Date {
  const [hours, minutes] = time.split(':').map(Number);
  const asUtc = dateOnly(day).getTime() + ((hours ?? 0) * 60 + (minutes ?? 0)) * 60_000;
  // As in berlinDayStart: the offset of the UTC guess, corrected once for the hours around a clock change.
  const first = new Date(asUtc - berlinOffsetMinutes(new Date(asUtc)) * 60_000);
  const found = new Date(asUtc - berlinOffsetMinutes(first) * 60_000);
  // In the hour that comes twice that lands on the second occurrence (winter time). One hour earlier the clock showed
  // the same time when the offset there is one hour more: then that is the first occurrence.
  const hourBefore = new Date(found.getTime() - 3_600_000);
  return berlinOffsetMinutes(hourBefore) - berlinOffsetMinutes(found) === 60 ? hourBefore : found;
}

/** The Berlin clock time of an instant, as HH:mm. */
export function berlinTime(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    at,
  );
}

/** A real calendar day as YYYY-MM-DD: not "2026-02-30", which `Date` would read as 2 March. */
export function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}
