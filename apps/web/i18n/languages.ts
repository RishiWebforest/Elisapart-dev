// LG-1 (slice 2g): the text files the portal ships and the languages it offers. Server only: it reads
// the `locales` rows through core. A file is found by its code (`messages/<code>.json`), so adding a
// language needs no change here.
import { coverageOf, languageRows, type Coverage } from '@elisapart/core';
import { DEFAULT_LOCALE, type OfferedLanguage } from './locales';

export type Messages = Record<string, Record<string, string>>;

const CODE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const files = new Map<string, Messages | null>();

/** The text file of a language, or null when the portal has none. */
export async function messagesFile(code: string): Promise<Messages | null> {
  if (!CODE.test(code)) return null;
  if (files.has(code)) return files.get(code) ?? null;
  let file: Messages | null;
  try {
    file = ((await import(`../messages/${code}.json`)) as { default: Messages }).default;
  } catch {
    file = null;
  }
  files.set(code, file);
  return file;
}

const merged = new Map<string, Messages>();

/** A language's texts with German for every text it lacks (LG-4). */
export async function messagesFor(code: string): Promise<Messages> {
  const known = merged.get(code);
  if (known) return known;
  const result = await mergeWithGerman(code);
  merged.set(code, result);
  return result;
}

async function mergeWithGerman(code: string): Promise<Messages> {
  const german = (await messagesFile(DEFAULT_LOCALE)) ?? {};
  if (code === DEFAULT_LOCALE) return german;
  const own = (await messagesFile(code)) ?? {};
  const result: Messages = {};
  for (const [group, texts] of Object.entries(german)) {
    const mine = Object.fromEntries(Object.entries(own[group] ?? {}).filter(([, text]) => text.trim() !== ''));
    result[group] = { ...texts, ...mine };
  }
  return result;
}

/** How much of each listed language the portal's files hold (SA-23 "translated"); languages without a file are left out. */
export async function shippedCoverage(): Promise<Record<string, Coverage>> {
  const german = (await messagesFile(DEFAULT_LOCALE)) ?? {};
  const out: Record<string, Coverage> = {};
  for (const row of await languageRows()) {
    const file = await messagesFile(row.code);
    if (file) out[row.code] = coverageOf(german, file);
  }
  return out;
}

/** The languages a person can choose: switched on and with a file. German always. */
export async function offeredLanguages(): Promise<OfferedLanguage[]> {
  const offered: OfferedLanguage[] = [];
  for (const row of await languageRows()) {
    if ((row.enabled || row.isDefault) && (await messagesFile(row.code)))
      offered.push({ code: row.code, nativeName: row.nativeName, direction: row.direction });
  }
  if (!offered.some((language) => language.code === DEFAULT_LOCALE))
    offered.unshift({ code: DEFAULT_LOCALE, nativeName: 'Deutsch', direction: 'LTR' });
  return offered;
}
