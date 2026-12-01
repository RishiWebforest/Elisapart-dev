// ER-3, ER-4 (slice 2h, decision D-6): what is kept of an error. A summary without personal data: the kind
// of error, its message with numbers, ids, addresses and quoted values taken out, the place in the code
// (file and line of the top frames), and where it happened as a pattern. The full message and trace stay
// in the server log. Pure functions, no imports: tested on their own.
import { createHash } from 'node:crypto';

export interface ErrorSummary {
  kind: string;
  message: string;
  /** "packages/core/src/modules/tasks/tasks.service.ts:412", top first; at most five. */
  frames: string[];
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[^\s"'<>()]+@[^\s"'<>()]+\.[a-z]{2,}/gi;

/** Takes out what could name a person or a record: quoted values, e-mail addresses, ids, numbers. */
export function scrub(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/`[^`]{0,400}`/g, '`…`')
    .replace(/"[^"]{0,400}"/g, '"…"')
    .replace(/'[^']{0,400}'/g, "'…'")
    .replace(/„[^“]{0,400}“/g, '„…“')
    .replace(EMAIL, '<e-mail>')
    .replace(UUID, '<id>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/\d+/g, '#')
    .trim()
    .slice(0, 300);
}

/** The place of a stack line, relative to the repository, without column. Null for lines outside our code. */
function frameOf(line: string): string | null {
  const match = /\(?((?:file:\/\/)?\/[^():]+|[\w@.[\]/-]+\.[cm]?[jt]sx?):(\d+):\d+\)?\s*$/.exec(line.trim());
  if (!match) return null;
  const [, file = '', row = ''] = match;
  if (file.includes('node:internal') || file.includes('/node_modules/')) return null;
  const relative = file
    .replace(/^file:\/\//, '')
    .replace(/^.*\/(packages|apps)\//, '$1/')
    .replace(/^.*\/\.next[^/]*\//, '.next/');
  return `${relative}:${row}`;
}

export function summarise(error: unknown): ErrorSummary {
  const known = error instanceof Error;
  const kind = (known ? error.name || error.constructor?.name : typeof error) || 'Error';
  const message = scrub(known ? error.message : String(error)) || '(no message)';
  const frames = known
    ? (error.stack ?? '')
        .split('\n')
        .slice(1)
        .map(frameOf)
        .filter((frame): frame is string => frame !== null)
        .slice(0, 5)
    : [];
  return { kind: kind.slice(0, 80), message, frames };
}

/** A route as a pattern: ids and numbers in the address become ":id", the query is dropped. */
export function routePattern(route: string | null | undefined): string | null {
  if (!route) return null;
  const path = route.split('?')[0] ?? '';
  return (
    path
      .split('/')
      .map((part) => (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part) || /^\d+$/.test(part) || /^[0-9a-f]{16,}$/i.test(part) ? ':id' : part))
      .join('/')
      .slice(0, 200) || '/'
  );
}

/** The module a route or job belongs to, for the dashboard: the first telling part of its name. */
export function moduleOf(source: 'API' | 'PAGE' | 'JOB', route: string | null): string {
  if (!route) return 'platform';
  if (source === 'JOB') return route.split('.')[0] ?? 'platform';
  const parts = route
    .replace(/^\/api\/v1/, '')
    .split('/')
    .filter(Boolean)
    // ER-10 (review 04, F-25): a page's route as the framework names it carries the folders that only
    // group pages ("(app)") and ends with the file ("page"); neither says which area failed. Before, every
    // failed page was filed under "(app)".
    .filter((part) => !/^\(.*\)$/.test(part))
    .filter(
      (part, index, all) => !(index === all.length - 1 && /^(page|layout|route|loading|error|not-found|template|default)$/.test(part)),
    );
  const isId = (part: string | undefined) => part === undefined || part === ':id' || /^\[.*\]$/.test(part);
  const [first, second] = parts;
  if (!first || isId(first)) return 'home';
  return (first === 'admin' || first === 'settings' || first === 'account') && !isId(second) ? (second as string) : first;
}

/** ER-3: identical failures share this: the kind, the cleaned message, where it happened and the top of the trace. */
export function fingerprintOf(source: string, route: string | null, summary: ErrorSummary, code: string | null): string {
  return createHash('sha256')
    .update([source, route ?? '', code ?? '', summary.kind, summary.message, ...summary.frames.slice(0, 3)].join('\n'))
    .digest('hex');
}
