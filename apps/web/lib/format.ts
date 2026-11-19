// Rule X-8 (MGMT-23): dates as DD.MM.YYYY and times in 24-hour form in every language, English
// included, always in the hotel's time zone (Europe/Berlin). Explicit parts instead of locale
// defaults, so English does not turn into 3/12/2026 or 2:30 PM.
export const TIME_ZONE = 'Europe/Berlin';

function parts(date: Date, timeZone: string) {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return values as Record<'day' | 'month' | 'year' | 'hour' | 'minute', string>;
}

export function formatDate(date: Date, timeZone = TIME_ZONE): string {
  const p = parts(date, timeZone);
  return `${p.day}.${p.month}.${p.year}`;
}

export function formatTime(date: Date, timeZone = TIME_ZONE): string {
  const p = parts(date, timeZone);
  return `${p.hour}:${p.minute}`;
}

export function formatDateTime(date: Date, timeZone = TIME_ZONE): string {
  return `${formatDate(date, timeZone)} ${formatTime(date, timeZone)}`;
}

/** "0:58": minutes and seconds of a countdown (e.g. "send again"). */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A calendar day stored as YYYY-MM-DD, shown as DD.MM.YYYY in every language (MGMT-23). */
export function formatDay(day: string): string {
  const [year, month, date] = day.slice(0, 10).split('-');
  return `${date}.${month}.${year}`;
}

/** Today's date in Berlin as YYYY-MM-DD, for date inputs and comparisons with stored days. */
export function todayInBerlin(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(now);
}
