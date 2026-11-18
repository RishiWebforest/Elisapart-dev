// The UI languages with a locale file (OQ-9: German and English at launch). A new language is a file
// in messages/, an entry here and a row in the locales table; no other code names languages.
export const LOCALES = ['de', 'en'] as const;
export type AppLocale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: AppLocale = 'de';

export const isLocale = (value: string | null | undefined): value is AppLocale => LOCALES.includes(value as AppLocale);

/**
 * Rule X-9: the person's own choice (saved as the language cookie at sign-in and when they change it),
 * else the browser's languages in order of preference, else German.
 */
export function negotiateLocale(cookie: string | null | undefined, acceptLanguage: string | null | undefined): AppLocale {
  if (isLocale(cookie)) return cookie;
  const wanted = (acceptLanguage ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = Number(params.find((p) => p.trim().startsWith('q='))?.split('=')[1] ?? '1');
      return { language: tag.toLowerCase().split('-')[0], q: Number.isNaN(q) ? 0 : q };
    })
    .filter((entry) => entry.language && entry.q > 0)
    .sort((a, b) => b.q - a.q);
  return wanted.map((entry) => entry.language).find(isLocale) ?? DEFAULT_LOCALE;
}

/** Text direction from the language itself (CLDR), so a right-to-left language needs no code change. */
export function directionOf(locale: string): 'ltr' | 'rtl' {
  const info = new Intl.Locale(locale) as Intl.Locale & {
    getTextInfo?: () => { direction: 'ltr' | 'rtl' };
    textInfo?: { direction: 'ltr' | 'rtl' };
  };
  return info.getTextInfo?.().direction ?? info.textInfo?.direction ?? 'ltr';
}
