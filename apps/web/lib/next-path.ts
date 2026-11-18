/** A `next` path from the URL, only if it stays on this site (no open redirect). */
export function safeNext(value: string | null | undefined, fallback = '/'): string {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') ? value : fallback;
}
