// What every list shares (slice 2a, rules LS-1 and LS-2): how a page number, an id and a sort order
// from outside are read, so that nothing the database cannot take ever reaches it.
import { validate } from 'uuid';
import { AppError } from './errors';

/** A well-formed id. Anything else never names a record, so the answer is "not found" before any query. */
export const isUuid = (value: unknown): value is string => typeof value === 'string' && validate(value);

/** `page` (1 or more) and `limit` (1 to `most`) of a request; whatever is not a number counts as not given. */
export function pageRequest(query: { page?: number; limit?: number }, standard = 25, most = 100): { page: number; limit: number } {
  const whole = (value: number | undefined, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return { page: Math.max(1, whole(query.page, 1)), limit: Math.min(most, Math.max(1, whole(query.limit, standard))) };
}

/**
 * LS-2: a page beyond the last one is answered with the last one. A list counts first, takes its page
 * from here and loads that; its answer names the page it shows, so the pager under it is right.
 */
export function pageWithin(page: number, limit: number, total: number): number {
  return Math.min(page, Math.max(1, Math.ceil(total / limit)));
}

export interface Sort<K extends string> {
  key: K;
  desc: boolean;
}

/**
 * LS-1: `sort` is one name of the list's fixed set, with `-` in front for descending. Nothing given is
 * the list's own order; anything else is refused.
 */
export function sortOf<K extends string>(value: string | null | undefined, allowed: readonly K[], standard: Sort<K>): Sort<K> {
  if (value === undefined || value === null || value === '') return standard;
  const desc = value.startsWith('-');
  const key = allowed.find((name) => name === (desc ? value.slice(1) : value));
  if (!key)
    throw new AppError('VALIDATION_ERROR', 400, 'This list cannot be sorted that way.', [
      { field: 'sort', code: 'not_sortable', message: `One of: ${allowed.join(', ')}` },
    ]);
  return { key, desc };
}

/** The `sort` value of an order, as it stands in an address. */
export const sortText = <K extends string>(sort: Sort<K>): string => `${sort.desc ? '-' : ''}${sort.key}`;

/**
 * A search word for `contains` and `startsWith`: `%`, `_` and `\` are plain characters, not wildcards
 * (review 03, F-12).
 */
export const likeText = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

/**
 * LS-3: where a list that grows without end goes on ("more"). Such a list is read newest first by a
 * moment and, for rows of the same moment, by id; the marker names the last row handed out.
 */
export const encodeCursor = (at: Date, id: string): string => Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');

export function decodeCursor(cursor: string): { at: Date; id: string } {
  const [moment, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const at = new Date(moment ?? '');
  if (!isUuid(id) || Number.isNaN(at.getTime()))
    throw new AppError('VALIDATION_ERROR', 400, 'The cursor is not valid.', [
      { field: 'query.cursor', code: 'invalid', message: 'Not valid' },
    ]);
  return { at, id };
}
