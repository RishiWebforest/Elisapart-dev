// Slice 2a, rules LS-1 to LS-3: what a list takes from outside, checked before anything reaches the
// database.
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, isUuid, likeText, pageRequest, pageWithin, sortOf, sortText } from '../../src/platform/lists';

describe('lists: ids, pages, order and markers from outside', () => {
  it('an id is 36 characters in the shape of an id, nothing else', () => {
    expect(isUuid('0190a0a0-0000-7000-8000-000000000000')).toBe(true);
    for (const value of ['a'.repeat(36), '-'.repeat(36), '0190a0a0-0000-7000-8000-00000000000', '', undefined, null, 7, {}])
      expect(isUuid(value), String(value)).toBe(false);
  });

  it('a page is a whole number from 1, a limit lies between 1 and the most a list hands out', () => {
    expect(pageRequest({})).toEqual({ page: 1, limit: 25 });
    expect(pageRequest({ page: 3.9, limit: 500 })).toEqual({ page: 3, limit: 100 });
    expect(pageRequest({ page: -4, limit: 0 })).toEqual({ page: 1, limit: 1 });
    expect(pageRequest({ page: Number.NaN, limit: Number.POSITIVE_INFINITY })).toEqual({ page: 1, limit: 25 });
    expect(pageRequest({ page: 1e20 }).page).toBe(1e20);
  });

  it('a page beyond the last is the last; an empty list has one page', () => {
    expect(pageWithin(1e20, 25, 51)).toBe(3);
    expect(pageWithin(2, 25, 51)).toBe(2);
    expect(pageWithin(7, 25, 0)).toBe(1);
  });

  it('an order is one name of the list, a minus in front turns it round; anything else is refused', () => {
    const allowed = ['name', 'status'] as const;
    const standard = { key: 'name', desc: false } as const;
    expect(sortOf(undefined, allowed, standard)).toEqual(standard);
    expect(sortOf('', allowed, standard)).toEqual(standard);
    expect(sortOf('-status', allowed, standard)).toEqual({ key: 'status', desc: true });
    expect(sortText(sortOf('-status', allowed, standard))).toBe('-status');
    for (const value of ['salary', '--name', 'name,status', 'Name', '-'])
      expect(() => sortOf(value, allowed, standard), value).toThrowError(
        expect.objectContaining({ code: 'VALIDATION_ERROR', status: 400 }),
      );
  });

  it('the signs of a search pattern are plain characters in a search word', () => {
    expect(likeText('50%_a\\b')).toBe('50\\%\\_a\\\\b');
    expect(likeText('Müller')).toBe('Müller');
  });

  it('a marker names a moment and an id; a made-up one is refused', () => {
    const at = new Date('2026-11-26T10:00:00.123Z');
    const id = '0190a0a0-0000-7000-8000-000000000000';
    expect(decodeCursor(encodeCursor(at, id))).toEqual({ at, id });
    for (const value of [
      '',
      'abc',
      Buffer.from('yesterday|x').toString('base64url'),
      Buffer.from(`${at.toISOString()}|nope`).toString('base64url'),
    ])
      expect(() => decodeCursor(value), value).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });
});
