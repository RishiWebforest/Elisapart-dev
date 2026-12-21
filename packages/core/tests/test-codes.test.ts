// Review 11 F-37: every hotel code a test file fixes is used by that file only, in core and web tests and the browser
// flows alike, so no file's set-up meets another file's hotel on the shared test database. A code drawn at random is
// not allowed in a web test (it could draw another file's fixed code).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');
const folders = ['packages/core/tests', 'apps/web/tests', 'apps/web/e2e'];

function filesIn(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return filesIn(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('test hotel codes', () => {
  it('each fixed code belongs to one test file', () => {
    const owners = new Map<string, Set<string>>();
    for (const file of folders.flatMap((folder) => filesIn(join(root, folder)))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/createUnit\(\s*['"]([A-Z0-9]+)['"]/g)) {
        const code = match[1] as string;
        owners.set(code, (owners.get(code) ?? new Set()).add(relative(root, file)));
      }
    }
    const shared = [...owners].filter(([, files]) => files.size > 1).map(([code, files]) => `${code}: ${[...files].join(', ')}`);
    expect(shared).toEqual([]);
    expect(owners.size).toBeGreaterThan(20);
  });

  it('no web test draws a code at random', () => {
    const random = filesIn(join(root, 'apps/web/tests')).filter((file) => /createUnit\(`[^`]*\$\{/.test(readFileSync(file, 'utf8')));
    expect(random.map((file) => relative(root, file))).toEqual([]);
  });
});
