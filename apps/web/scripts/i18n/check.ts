// pnpm i18n:check (foundation plan B6 step 5, rule X-10; LG-1 of slice 2g): every file in messages/ is
// a language. Each must have the keys of German (de.json, the reference) and no other, every message
// must parse as ICU, each must use German's placeholders, nothing may be empty, and keys follow
// group.slug. CI fails otherwise. No language is named here but the reference.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';

const dir = resolve(import.meta.dirname, '../../messages');
const REFERENCE = 'de';
const LOCALES = [
  REFERENCE,
  ...readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -5))
    .filter((code) => code !== REFERENCE)
    .sort(),
];
const KEY = /^[a-z0-9]+\.[a-z0-9-]+$/;

function flatten(value: unknown, prefix = '', out = new Map<string, string>()): Map<string, string> {
  if (typeof value === 'string') out.set(prefix, value);
  else if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) flatten(child, prefix ? `${prefix}.${key}` : key, out);
  else out.set(prefix, String(value));
  return out;
}

function placeholders(elements: MessageFormatElement[], out = new Set<string>()): Set<string> {
  for (const element of elements) {
    if (element.type === TYPE.argument || element.type === TYPE.number || element.type === TYPE.date || element.type === TYPE.time)
      out.add(element.value);
    if (element.type === TYPE.plural || element.type === TYPE.select) {
      out.add(element.value);
      for (const option of Object.values(element.options)) placeholders(option.value, out);
    }
    if (element.type === TYPE.tag) {
      out.add(`<${element.value}>`);
      placeholders(element.children, out);
    }
  }
  return out;
}

const files = Object.fromEntries(
  LOCALES.map((locale) => [locale, flatten(JSON.parse(readFileSync(resolve(dir, `${locale}.json`), 'utf8')))]),
) as Record<string, Map<string, string>>;
const problems: string[] = [];
const keys = new Set(Object.values(files).flatMap((file) => [...file.keys()]));

for (const key of [...keys].sort()) {
  if (!KEY.test(key)) problems.push(`${key}: key must look like group.slug`);
  const found: Partial<Record<string, Set<string>>> = {};
  for (const locale of LOCALES) {
    const message = files[locale]?.get(key);
    if (message === undefined) {
      problems.push(`${key}: missing in ${locale}.json`);
      continue;
    }
    if (message.trim() === '') problems.push(`${key}: empty in ${locale}.json`);
    try {
      found[locale] = placeholders(parse(message));
    } catch (error) {
      problems.push(`${key} (${locale}): not a valid ICU message: ${(error as Error).message}`);
    }
  }
  const reference = found[REFERENCE];
  for (const locale of LOCALES.slice(1)) {
    const other = found[locale];
    if (reference && other && [...reference].sort().join() !== [...other].sort().join())
      problems.push(
        `${key}: placeholders differ (${REFERENCE}: ${[...reference].join(', ') || '–'}; ${locale}: ${[...other].join(', ') || '–'})`,
      );
  }
}

if (problems.length) {
  process.stderr.write(`${problems.length} problem(s) in the locale files:\n${problems.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(`locale files ok: ${keys.size} keys in ${LOCALES.join(', ')}\n`);
