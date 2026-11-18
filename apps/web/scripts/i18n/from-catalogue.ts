// One-time import (foundation plan B6, steps 1–3): design/03-ui-strings.md → messages/de.json, en.json.
// The catalogue was checked against the Figma `strings` collection on 18 Nov 2026 (all 91 key groups
// have the same checksum, see checksums.ts). From then on the locale files are the source; this
// script is kept for the record and refuses to overwrite files that exist.
//   `group/slug` becomes { "group": { "slug": … } }, which suits next-intl's dotted paths.
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readCatalogue } from './catalogue.ts';

const [catalogue, outDir = resolve(import.meta.dirname, '../../messages')] = process.argv.slice(2);
if (!catalogue) throw new Error('usage: from-catalogue.ts <catalogue.md> [messages dir]');

const entries = readCatalogue(catalogue);
for (const locale of ['de', 'en'] as const) {
  const file = resolve(outDir, `${locale}.json`);
  if (existsSync(file)) throw new Error(`${file} exists: the locale files are the source now; edit them instead`);
  const nested: Record<string, Record<string, string>> = {};
  for (const entry of [...entries].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const [group, slug] = entry.key.split('/') as [string, string];
    (nested[group] ??= {})[slug] = entry[locale];
  }
  writeFileSync(file, `${JSON.stringify(nested, null, 2)}\n`);
  process.stdout.write(`${file}: ${entries.length} keys in ${Object.keys(nested).length} groups\n`);
}
