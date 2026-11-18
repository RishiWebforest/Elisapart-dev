// Language choice (rule X-9), text direction and the fixed date and time formats (rule X-8).
import { describe, expect, it } from 'vitest';
import { directionOf, negotiateLocale } from '../i18n/locales';
import { formatCountdown, formatDate, formatDateTime, formatTime } from '../lib/format';

describe('which language', () => {
  it('the person’s own choice wins', () => expect(negotiateLocale('en', 'de-DE,de;q=0.9')).toBe('en'));
  it('else the browser’s languages in order of preference', () => {
    expect(negotiateLocale(null, 'fr-FR,fr;q=0.9,en-US;q=0.8,de;q=0.7')).toBe('en');
    expect(negotiateLocale(null, 'de;q=0.5,en;q=0.9')).toBe('en');
    expect(negotiateLocale(undefined, 'en-GB')).toBe('en');
  });
  it('else German, also for a language we do not have or a broken header', () => {
    expect(negotiateLocale(null, 'fr,es;q=0.8')).toBe('de');
    expect(negotiateLocale('xx', ';;;q=abc')).toBe('de');
    expect(negotiateLocale(null, null)).toBe('de');
  });
});

describe('text direction', () => {
  it('comes from the language itself', () => {
    expect(directionOf('de')).toBe('ltr');
    expect(directionOf('en')).toBe('ltr');
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('ps')).toBe('rtl');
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
