// LG-1 (slice 2g): a text core keeps per language (a role's name, a category's label), in the reader's
// language, else in German. The browser side of core's `textIn`.
export function textIn<T>(texts: { de: T } & Partial<Record<string, T>>, locale: string | null | undefined): T {
  return (locale ? texts[locale] : undefined) ?? texts.de;
}
