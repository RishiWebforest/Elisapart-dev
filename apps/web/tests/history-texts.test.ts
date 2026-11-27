// Slice 2d (HI-2): every field that core writes into the audit log by name has a name in the History
// panel, in German and English; every kind of change and every registered record type too. A field
// without one would read "Other field (…)".
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, RECORD_TYPE_NAMES } from '@elisapart/core';
import de from '../messages/de.json';
import en from '../messages/en.json';

const kebab = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[_.\s]+/g, '-')
    .toLowerCase();

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'generated') return [];
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

const core = resolve(import.meta.dirname, '../../../packages/core/src');
const written = new Set<string>();
for (const file of sources(core)) {
  for (const match of readFileSync(file, 'utf8').matchAll(/\{ field: '([A-Za-z.]+)', old:/g)) written.add(match[1] as string);
}

describe('the names the History panel and the audit search use', () => {
  it('finds the fields written into the audit log', () => expect(written.size).toBeGreaterThan(30));

  it('every field written into the audit log has a name in both languages', () => {
    const missing = [...written].filter((field) => {
      const key = `field-${kebab(field)}`;
      return !(key in de.history) || !(key in en.history);
    });
    expect(missing).toEqual([]);
  });

  it('every kind of change and every record type has a name in both languages', () => {
    const keys = [...AUDIT_ACTIONS.map((action) => `action-${kebab(action)}`), ...RECORD_TYPE_NAMES.map((type) => `entity-${kebab(type)}`)];
    expect(keys.filter((key) => !(key in de.history) || !(key in en.history))).toEqual([]);
  });
});
