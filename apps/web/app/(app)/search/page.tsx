// COM-06 Search (/search): from the box in the top bar (SE-10, D-12). The address holds the words and
// the filters, so a search can be linked and reloaded.
import { search, SEARCH_KINDS, SEARCH_STATES, type SearchKind, type SearchResult, type SearchState } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { periodOf, SEARCH_PERIODS } from '@/lib/search-period';
import { requirePage } from '@/server/pages';
import { SearchPage, type SearchFilters } from './search-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('search');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { overview, ctx } = await requirePage();
  const units = overview.units ?? [];
  const filters: SearchFilters = {
    q: (one('q') ?? '').slice(0, 200),
    unit: units.find((unit) => unit.id === one('unit'))?.id ?? null,
    kind: SEARCH_KINDS.find((kind) => kind === one('kind')) ?? null,
    period: SEARCH_PERIODS.find((period) => period === one('period')) ?? null,
    state: (SEARCH_STATES.find((state) => state === one('state')) ?? 'all') as SearchState,
  };
  let initial: SearchResult | null = null;
  let problem: 'unavailable' | 'too-short' | null = null;
  if (filters.q.trim()) {
    try {
      initial = await search(ctx, { ...filters, kind: filters.kind as SearchKind | null, ...periodOf(filters.period) });
    } catch (error) {
      problem = (error as { code?: string }).code === 'SEARCH_UNAVAILABLE' ? 'unavailable' : 'too-short';
    }
  }
  return (
    <SearchPage
      units={units.map((unit) => ({ id: unit.id, shortName: unit.shortName }))}
      filters={filters}
      initial={initial ? JSON.parse(JSON.stringify(initial)) : null}
      problem={problem}
    />
  );
}
