// The period choices of the search (COM-06, SE-5) as Berlin days, for the page and its client.
export const SEARCH_PERIODS = ['30d', 'year', 'last-year'] as const;
export type SearchPeriod = (typeof SEARCH_PERIODS)[number];

export function periodOf(period: string | null, now: Date = new Date()): { from?: string; to?: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(now);
  const year = Number(today.slice(0, 4));
  if (period === '30d') return { from: new Date(Date.parse(`${today}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10), to: today };
  if (period === 'year') return { from: `${year}-01-01`, to: `${year}-12-31` };
  if (period === 'last-year') return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
  return {};
}
