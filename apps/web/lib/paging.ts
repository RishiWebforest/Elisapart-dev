// UI rule U-2: every list that pages reads `page` and `limit` from the address the same way and offers
// the same page sizes. The services cap a page at 100 rows.
export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 25;

/** `page` (1 or more) and `limit` (one of PAGE_SIZES) from a page's search parameters. */
export function pagingOf(one: (name: string) => string | undefined): { page: number; limit: number } {
  const page = Math.max(1, Number.parseInt(one('page') ?? '1', 10) || 1);
  const asked = Number.parseInt(one('limit') ?? '', 10);
  const limit = PAGE_SIZES.find((size) => size === asked) ?? DEFAULT_PAGE_SIZE;
  return { page, limit };
}

/** Writes `page` and `limit` into the parameters, leaving out the defaults so addresses stay short. */
export function setPaging(params: URLSearchParams, page: number, limit: number): URLSearchParams {
  if (page > 1) params.set('page', String(page));
  if (limit !== DEFAULT_PAGE_SIZE) params.set('limit', String(limit));
  return params;
}

/**
 * UI rule U-9: `sort` from a page's search parameters, if it names one of the list's columns (with or
 * without `-` in front). Anything else is left out, and the list comes in its own order.
 */
export function sortParam(value: string | undefined, allowed: readonly string[]): string | undefined {
  return value && allowed.includes(value.replace(/^-/, '')) ? value : undefined;
}
