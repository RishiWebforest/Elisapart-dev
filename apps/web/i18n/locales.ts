// Rule X-9 and LG-1 (slice 2g): which language a page is in. No language is named here: the offered
// languages are the switched-on rows of the `locales` table that have a text file in `messages/`
// (`i18n/languages.ts`, on the server). A new language is its file and its row, nothing else.
export const DEFAULT_LOCALE = 'de';

/** A language as the account menu and My profile offer it. */
export interface OfferedLanguage {
  code: string;
  nativeName: string;
  direction: 'LTR' | 'RTL';
}

/**
 * The person's own choice (saved as the language cookie at sign-in and when they change it), else the
 * browser's languages in order of preference, else German; only languages on offer count.
 */
export function negotiateLocale(
  cookie: string | null | undefined,
  acceptLanguage: string | null | undefined,
  offered: readonly string[],
): string {
  const has = (code: string | null | undefined): code is string => !!code && offered.includes(code);
  if (has(cookie)) return cookie;
  const wanted = (acceptLanguage ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = Number(params.find((p) => p.trim().startsWith('q='))?.split('=')[1] ?? '1');
      const [language = '', region] = tag.split('-');
      return {
        tag: region ? `${language.toLowerCase()}-${region.toUpperCase()}` : language.toLowerCase(),
        language: language.toLowerCase(),
        q: Number.isNaN(q) ? 0 : q,
      };
    })
    .filter((entry) => entry.language && entry.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const entry of wanted) {
    if (has(entry.tag)) return entry.tag;
    if (has(entry.language)) return entry.language;
  }
  return DEFAULT_LOCALE;
}

/** The writing direction the browser's language data proposes for a code; the row decides (LG-5). */
export function proposedDirection(code: string): 'LTR' | 'RTL' {
  try {
    const info = new Intl.Locale(code) as Intl.Locale & {
      getTextInfo?: () => { direction: 'ltr' | 'rtl' };
      textInfo?: { direction: 'ltr' | 'rtl' };
    };
    return (info.getTextInfo?.().direction ?? info.textInfo?.direction) === 'rtl' ? 'RTL' : 'LTR';
  } catch {
    return 'LTR';
  }
}
