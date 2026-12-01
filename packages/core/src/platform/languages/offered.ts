// The languages the portal offers, for every page and for every text core writes itself (slice 2g, LG-1;
// rule LG-7 of the fix round for review 04). Kept apart from the languages service so the rights engine can
// ask which language a person gets without importing the service (which itself needs the engine).
import { systemScope, withScope } from '../../db/scope';

export interface LanguageRow {
  code: string;
  name: string;
  nativeName: string;
  direction: 'LTR' | 'RTL';
  enabled: boolean;
  isDefault: boolean;
}

export const DEFAULT_LANGUAGE = 'de';

let cache: { at: number; rows: LanguageRow[] } | null = null;
/** The read under way, shared: many pages at once ask for the languages; one read answers them all. */
let loading: Promise<LanguageRow[]> | null = null;
const CACHE_MS = 30_000;
/** Counts the changes: see `languageRows`. */
let generation = 0;

/**
 * Every language row, read as the system: who may see a page in a language is not a right. Cached 30 s
 * per process, and one read at a time (the root layout, the app frame and the texts of a page ask at the
 * same moment; each read would take a connection from the pool); a change here clears it.
 */
export async function languageRows(): Promise<LanguageRow[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  if (loading) return loading;
  // LG-7 (review 04, F-26): a read that began before a change must not put its rows back afterwards. Each
  // change starts a new generation; a read keeps its rows for later readers only if it is still current.
  const mine = generation;
  const read: Promise<LanguageRow[]> = withScope(systemScope('languages offered on every page'), (tx) =>
    tx.locale.findMany({
      select: { code: true, name: true, nativeName: true, direction: true, enabled: true, isDefault: true },
      orderBy: [{ isDefault: 'desc' }, { enabled: 'desc' }, { code: 'asc' }],
    }),
  )
    .then((rows) => {
      if (mine === generation) cache = { at: Date.now(), rows };
      return rows;
    })
    .finally(() => {
      if (loading === read) loading = null;
    });
  loading = read;
  return read;
}

export function clearLanguageCache(): void {
  generation += 1;
  cache = null;
  loading = null;
}

/**
 * LG-7 (review 04, F-26): the language a person gets for what core writes itself (e-mails, push texts,
 * export headers): their own while it is offered, else the default. A language that was switched off no
 * longer drives anything; the person's choice stays on their account and counts again when it is back.
 */
export async function offeredLocale(locale: string | null | undefined): Promise<string> {
  return offeredAmong(await languageRows(), locale);
}

/** The same with the rows in hand: for code inside a transaction, which reads the rows before it starts. */
export function offeredAmong(rows: readonly LanguageRow[], locale: string | null | undefined): string {
  const fallback = rows.find((row) => row.isDefault)?.code ?? DEFAULT_LANGUAGE;
  return locale && rows.some((row) => row.code === locale && (row.enabled || row.isDefault)) ? locale : fallback;
}
