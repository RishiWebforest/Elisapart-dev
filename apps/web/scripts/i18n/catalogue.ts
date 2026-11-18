// Reads design/03-ui-strings.md, the catalogue exported from the Figma `strings` collection:
// one table row per key, `| \`group/slug\` | de | en |`.
import { readFileSync } from 'node:fs';

export interface Entry {
  key: string;
  de: string;
  en: string;
}

export function readCatalogue(path: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^\| `([^`]+)` \| (.*) \| (.*) \|$/.exec(line);
    if (!match) continue;
    const [, key, de, en] = match as unknown as [string, string, string, string];
    // Line breaks inside a cell are written as <br> in Markdown; Figma holds real ones.
    const text = (value: string) => value.replaceAll('<br>', '\n');
    entries.push({ key, de: text(de), en: text(en) });
  }
  return entries;
}

/** FNV-1a over UTF-16 code units: the same function runs inside Figma, so both sides can be compared. */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** One checksum per key group (the part before the slash), over the sorted keys with both texts. */
export function groupChecksums(entries: readonly Entry[]): Record<string, { count: number; hash: string }> {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const group = entry.key.split('/')[0] as string;
    groups.set(group, [...(groups.get(group) ?? []), entry]);
  }
  const result: Record<string, { count: number; hash: string }> = {};
  for (const [group, list] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const text = [...list]
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map((e) => `${e.key}\u0001${e.de}\u0001${e.en}\u0002`)
      .join('');
    result[group] = { count: list.length, hash: fnv1a(text) };
  }
  return result;
}
