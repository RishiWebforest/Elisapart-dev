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
