// Language choice (rule X-9, LG-1 of slice 2g), the proposed text direction (LG-5) and the fixed date
// and time formats (rule X-8).
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { coverageOf } from '@elisapart/core';
import { describe, expect, it } from 'vitest';
import { negotiateLocale, proposedDirection } from '../i18n/locales';
import { formatCountdown, formatDate, formatDateTime, formatTime } from '../lib/format';

const offered = ['de', 'en'];

describe('which language', () => {
  it('the person’s own choice wins', () => expect(negotiateLocale('en', 'de-DE,de;q=0.9', offered)).toBe('en'));
  it('else the browser’s languages in order of preference', () => {
    expect(negotiateLocale(null, 'fr-FR,fr;q=0.9,en-US;q=0.8,de;q=0.7', offered)).toBe('en');
    expect(negotiateLocale(null, 'de;q=0.5,en;q=0.9', offered)).toBe('en');
    expect(negotiateLocale(undefined, 'en-GB', offered)).toBe('en');
  });
  it('else German, also for a language we do not have or a broken header', () => {
    expect(negotiateLocale(null, 'fr,es;q=0.8', offered)).toBe('de');
    expect(negotiateLocale('xx', ';;;q=abc', offered)).toBe('de');
    expect(negotiateLocale(null, null, offered)).toBe('de');
  });
  it('only languages on offer: a switched-off language falls back (LG-3), a new one counts once offered', () => {
    expect(negotiateLocale('en', 'en', ['de'])).toBe('de');
    expect(negotiateLocale('tr', null, offered)).toBe('de');
    expect(negotiateLocale('tr', null, [...offered, 'tr'])).toBe('tr');
    expect(negotiateLocale(null, 'pt-br,pt;q=0.8', [...offered, 'pt-BR'])).toBe('pt-BR');
  });
});

describe('languages are files (LG-1, LG-4)', () => {
  it('every file in messages/ is a language; no list in code', () => {
    const codes = readdirSync(resolve(import.meta.dirname, '../messages')).filter((name) => name.endsWith('.json'));
    expect(codes).toEqual(expect.arrayContaining(['de.json', 'en.json']));
  });
  it('a file with fewer texts is counted, empty texts as missing', () => {
    const german = { a: { one: 'Eins', two: 'Zwei' }, b: { three: 'Drei', four: 'Vier' } };
    expect(coverageOf(german, german)).toEqual({ percent: 100, missing: 0 });
    expect(coverageOf(german, { a: { one: 'One', two: ' ' }, b: { three: 'Three' } })).toEqual({ percent: 50, missing: 2 });
    expect(coverageOf(german, {})).toEqual({ percent: 0, missing: 4 });
  });
});

describe('text direction', () => {
  it('is proposed from the language itself; the row decides', () => {
    expect(proposedDirection('de')).toBe('LTR');
    expect(proposedDirection('en')).toBe('LTR');
    expect(proposedDirection('ar')).toBe('RTL');
    expect(proposedDirection('ps')).toBe('RTL');
    expect(proposedDirection('not a code')).toBe('LTR');
  });
});

describe('dates and times', () => {
  it('are DD.MM.YYYY and 24-hour in Berlin time, whatever the language', () => {
    const at = new Date('2026-03-12T13:05:00Z');
    expect(formatDate(at)).toBe('12.03.2026');
    expect(formatTime(at)).toBe('14:05');
    expect(formatDateTime(at)).toBe('12.03.2026 14:05');
  });
  it('follow the summer-time change and the date line in Berlin', () => {
    expect(formatTime(new Date('2026-07-01T10:00:00Z'))).toBe('12:00');
    expect(formatDateTime(new Date('2026-12-31T23:30:00Z'))).toBe('01.01.2027 00:30');
  });
  it('count down as m:ss', () => {
    expect(formatCountdown(58)).toBe('0:58');
    expect(formatCountdown(125.2)).toBe('2:06');
    expect(formatCountdown(-3)).toBe('0:00');
  });
});
