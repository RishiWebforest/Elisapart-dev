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

/** The calendar day before a YYYY-MM-DD day: the last day of a period stored as "up to, not including". */
export function dayBefore(day: string): string {
  const date = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** Today's date in Berlin as YYYY-MM-DD, for date inputs and comparisons with stored days. */
export function todayInBerlin(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(now);
}

/**
 * The value of a date-and-time field (YYYY-MM-DDTHH:mm) for a moment, as the clock shows it in the
 * hotel's time zone. The browser's own zone plays no part: someone travelling enters hotel time.
 */
export function toFieldValue(date: Date, timeZone = TIME_ZONE): string {
  const p = parts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/**
 * The moment a date-and-time field value means, read as clock time in the hotel's time zone. Review 10 F-15: the core's
 * rule (`berlinDayTime`): a clock time of October's repeated hour is its first occurrence; a time the clock skips in
 * March does not exist and is refused (a `RangeError`; ask `clockTimeExists` first).
 */
export function fromFieldValue(value: string, timeZone = TIME_ZONE): Date {
  const wanted = value.slice(0, 16);
  const asUtc = new Date(`${wanted}:00Z`);
  // How far the zone's clock is ahead of UTC at a moment (whole minutes).
  const ahead = (moment: Date) => new Date(`${toFieldValue(moment, timeZone)}:00Z`).getTime() - moment.getTime();
  // The offsets on either side of a clock change near this value; each gives a candidate, earliest first.
  const offsets = [...new Set([ahead(new Date(asUtc.getTime() - 6 * 3_600_000)), ahead(new Date(asUtc.getTime() + 6 * 3_600_000))])];
  const found = offsets
    .map((offset) => new Date(asUtc.getTime() - offset))
    .filter((moment) => toFieldValue(moment, timeZone) === wanted)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (!found) throw new RangeError(`${wanted} does not exist in ${timeZone} (the clock skips it)`);
  return found;
}

/** DT-1: whether the hotel's clocks show this date and time at all (not on the March night they skip it). */
export function clockTimeExists(value: string, timeZone = TIME_ZONE): boolean {
  try {
    fromFieldValue(value, timeZone);
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/** An amount in cents as euros, "2.450,00 €", the same in every language (as the dates, X-8). */
/**
 * Review 05, F-15: an amount in euros as the screen's language writes it, to cents. German `2.450,50` or
 * `2450,50`; English `2,450.50` or `2450.50`; at most two decimal places; a euro sign may stand around it.
 * Anything else (a dot read as a thousands separator in English, a stray letter) is refused: undefined.
 */
export function parseAmount(text: string, locale: string): number | undefined {
  const plain = text.replace(/€/g, '').trim();
  const [group, decimal] = locale.startsWith('de') ? ['.', ','] : [',', '.'];
  const g = group === '.' ? '\\.' : ',';
  const d = decimal === '.' ? '\\.' : ',';
  const pattern = new RegExp(`^(\\d{1,3}(${g}\\d{3})+|\\d+)(${d}\\d{1,2})?$`);
  if (!pattern.test(plain)) return undefined;
  const [whole = '', fraction = ''] = plain.split(decimal);
  const cents = Number(whole.split(group).join('')) * 100 + Number(fraction.padEnd(2, '0') || '0');
  return Number.isSafeInteger(cents) ? cents : undefined;
}

export function formatEuro(cents: number): string {
  return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
}

/** Minutes as hours with up to two decimals, "38,5" (German decimal comma in every language, as amounts). */
export function formatHours(minutes: number): string {
  return new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(minutes / 60);
}

/**
 * The next moment a clock time (HH:mm) shows in the hotel's time zone: today if still ahead, else tomorrow. EMP-04's
 * "back at" and "ends at": a return at 00:30 typed at 22:00 means tomorrow.
 */
export function nextClockTime(clock: string, now = new Date(), timeZone = TIME_ZONE): { at: Date; tomorrow: boolean } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
  // Review 10 F-15: either pass of October's repeated hour that is still ahead; a time skipped today is tomorrow's.
  if (clockTimeExists(`${today}T${clock}`, timeZone)) {
    const first = fromFieldValue(`${today}T${clock}`, timeZone);
    const second = new Date(first.getTime() + 3_600_000);
    for (const at of toFieldValue(second, timeZone) === toFieldValue(first, timeZone) ? [first, second] : [first])
      if (at.getTime() > now.getTime()) return { at, tomorrow: false };
  }
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { at: fromFieldValue(`${tomorrow}T${clock}`, timeZone), tomorrow: true };
}

/** Minutes as hours to one decimal, "3,1" (EMP-04's time worked so far; the decimal comma in every language). */
export function formatHoursTenths(minutes: number): string {
  return new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(minutes / 60);
}

/** A number of days with up to one or two decimals, "5,5". */
export function formatDays(days: number): string {
  return new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(days);
}

/** The moment a Berlin calendar day begins (00:00 there), whatever the daylight-saving time. */
export function startOfBerlinDay(day: string): Date {
  const utc = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  const wall = (zone: string) => new Date(utc.toLocaleString('en-US', { timeZone: zone }));
  return new Date(utc.getTime() - (wall(TIME_ZONE).getTime() - wall('UTC').getTime()));
}
