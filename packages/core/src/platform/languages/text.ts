// LG-1 (slice 2g): picking the language of a set of texts. Core keeps its own texts (e-mails, push
// texts, export headers, list labels) as one entry per language; a language without an entry gets German.
// No imports: mail, notifications and exports use it.

/**
 * A text in the person's language, else in German (LG-1). Core keeps its own texts (e-mails, export
 * headers, list labels) as one entry per language; a language without an entry gets German.
 */
export function textIn<T>(texts: { de: T } & Partial<Record<string, T>>, locale: string | null | undefined): T {
  return (locale ? texts[locale] : undefined) ?? texts.de;
}

/** The language of a set of texts to use for a person: theirs when the texts have it, else German (LG-1). */
export function languageIn<T extends { de: unknown }>(texts: T, locale: string | null | undefined): keyof T & string {
  return locale && Object.hasOwn(texts, locale) ? (locale as keyof T & string) : 'de';
}
