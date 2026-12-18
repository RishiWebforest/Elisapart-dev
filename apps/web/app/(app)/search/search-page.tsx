'use client';
// COM-06 Search. One list of hits by relevance with "more" (U-10), the counts per kind, filters by hotel,
// kind, period and active / archive (SE-5). Searches as you type after a short pause (D-12). States:
// nothing typed yet, too short, no hits ("Reset filters"), archived hits only, a hit inside a document
// with its sentence and "Open page N" (SE-7), search temporarily unavailable (SE-9).
import type { SearchHit, SearchKind, SearchResult, SearchState } from '@elisapart/core';
import { Archive, Building2, Check, ClockAlert, CloudOff, Contact, FileText, SearchX, UserRound, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/admin/badge';
import { selectClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar } from '@/components/admin/list-toolbar';
import { More, useMore } from '@/components/admin/more';
import { PageHeader } from '@/components/admin/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, apiPage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { periodOf, SEARCH_PERIODS } from '@/lib/search-period';

export interface SearchFilters {
  q: string;
  unit: string | null;
  kind: string | null;
  period: string | null;
  state: SearchState;
}

const KINDS: SearchKind[] = ['task', 'file', 'employee', 'account', 'hotel', 'time-correction'];
const ICONS: Record<SearchKind, LucideIcon> = {
  task: Check,
  file: FileText,
  employee: Contact,
  account: UserRound,
  hotel: Building2,
  'time-correction': ClockAlert,
};
const PAUSE_MS = 350;

const paramsOf = (filters: SearchFilters, cursor?: string) => {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.unit) params.set('unit', filters.unit);
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.period) params.set('period', filters.period);
  if (filters.state !== 'all') params.set('state', filters.state);
  if (cursor) params.set('cursor', cursor);
  return params;
};

/** What the API takes: the period as two days. */
const apiParams = (filters: SearchFilters, cursor?: string) => {
  const params = paramsOf(filters, cursor);
  params.delete('period');
  const { from, to } = periodOf(filters.period);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params;
};

/** The names of the kinds and periods (spelled out, so the text check sees every key). */
function useLabels() {
  const t = useTranslations('search');
  const kinds: Record<SearchKind, string> = {
    task: t('kind-task'),
    file: t('kind-file'),
    employee: t('kind-employee'),
    account: t('kind-account'),
    hotel: t('kind-hotel'),
    'time-correction': t('kind-time-correction'),
  };
  const periods: Record<(typeof SEARCH_PERIODS)[number], string> = {
    '30d': t('period-30d'),
    year: t('period-year'),
    'last-year': t('period-last-year'),
  };
  return { kinds, periods };
}

export function SearchPage({
  units,
  filters: start,
  initial,
  problem: startProblem,
}: {
  units: { id: string; shortName: string }[];
  filters: SearchFilters;
  initial: SearchResult | null;
  problem: 'unavailable' | 'too-short' | null;
}) {
  const t = useTranslations('search');
  const [filters, setFilters] = useState(start);
  const [found, setResult] = useState(initial);
  const [trouble, setProblem] = useState(startProblem);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);
  const labels = useLabels();

  // The words or a filter changed: search again after a short pause, and keep the address in step.
  useEffect(() => {
    const same = JSON.stringify(filters) === JSON.stringify(start);
    if (same && (initial || startProblem)) return;
    const query = paramsOf(filters).toString();
    window.history.replaceState(null, '', query ? `/search?${query}` : '/search');
    const ticket = (asked.current += 1);
    // Nothing typed: nothing to ask; what was found before is not shown (below).
    if (!filters.q.trim()) return;
    const timer = setTimeout(() => {
      setBusy(true);
      apiPage<SearchResult>(`/search?${apiParams(filters).toString()}`, { background: true })
        .then((page) => {
          if (ticket !== asked.current) return;
          setResult({ ...page.data, nextCursor: page.meta.nextCursor ?? null });
          setProblem(null);
        })
        .catch((error: unknown) => {
          if (ticket !== asked.current) return;
          setResult(null);
          setProblem(error instanceof ApiError && error.code === 'SEARCH_UNAVAILABLE' ? 'unavailable' : 'too-short');
        })
        .finally(() => (ticket === asked.current ? setBusy(false) : undefined));
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [filters, start, initial, startProblem]);

  const typed = Boolean(filters.q.trim());
  const result = typed ? found : null;
  const problem = typed ? trouble : null;
  const change = (patch: Partial<SearchFilters>) => setFilters((current) => ({ ...current, ...patch }));
  const reset = () => change({ unit: null, kind: null, period: null, state: 'all' });
  const filtered = Boolean(filters.unit || filters.kind || filters.period || filters.state !== 'all');
  const kindLabel = (kind: SearchKind) => labels.kinds[kind];
  const subtitle = result
    ? result.total === 0
      ? t('subtitle-none')
      : t(result.capped ? 'subtitle-capped' : 'subtitle', { count: result.total, kinds: Object.keys(result.counts).length })
    : t('subtitle-start');

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t('title')} subtitle={subtitle} />
      <ListToolbar>
        <form role="search" className="flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
          <Input
            type="search"
            autoFocus
            aria-label={t('field')}
            placeholder={t('placeholder')}
            value={filters.q}
            maxLength={200}
            onChange={(e) => change({ q: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <select
              aria-label={t('hotel')}
              className={selectClass}
              value={filters.unit ?? ''}
              onChange={(e) => change({ unit: e.target.value || null })}
            >
              <option value="">{t('hotel-all')}</option>
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.shortName}
                </option>
              ))}
            </select>
            <select
              aria-label={t('kind')}
              className={selectClass}
              value={filters.kind ?? ''}
              onChange={(e) => change({ kind: e.target.value || null })}
            >
              <option value="">{t('kind-all')}</option>
              {KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kindLabel(kind)}
                </option>
              ))}
            </select>
            <select
              aria-label={t('period')}
              className={selectClass}
              value={filters.period ?? ''}
              onChange={(e) => change({ period: e.target.value || null })}
            >
              <option value="">{t('period-all')}</option>
              {SEARCH_PERIODS.map((period) => (
                <option key={period} value={period}>
                  {labels.periods[period]}
                </option>
              ))}
            </select>
            <select
              aria-label={t('state')}
              className={selectClass}
              value={filters.state}
              onChange={(e) => change({ state: e.target.value as SearchState })}
            >
              <option value="all">{t('state-all')}</option>
              <option value="active">{t('state-active')}</option>
              <option value="archive">{t('state-archive')}</option>
            </select>
          </div>
        </form>
      </ListToolbar>

      <div aria-live="polite" aria-busy={busy} className="flex flex-col gap-3">
        {problem === 'unavailable' ? (
          <ListEmpty
            on="page"
            icon={CloudOff}
            title={t('unavailable')}
            text={t('unavailable-text')}
            action={
              <Button variant="outline" onClick={() => change({ q: `${filters.q}` })}>
                {t('retry')}
              </Button>
            }
          />
        ) : problem === 'too-short' ? (
          <p className="text-sm text-fg-muted">{t('too-short')}</p>
        ) : null}
        {result && result.total === 0 ? (
          <ListEmpty
            on="page"
            icon={SearchX}
            title={t('empty', { q: result.q })}
            text={t('empty-text')}
            action={
              filtered ? (
                <Button variant="outline" onClick={reset}>
                  {t('reset-filters')}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        {result && result.archivedOnly && filters.state !== 'archive' ? (
          <Alert tone="neutral" title={t('archived-only')}>
            {t('archived-only-text', { q: result.q })}
          </Alert>
        ) : null}
        {result && result.total > 0 ? <Hits key={paramsOf(filters).toString()} result={result} filters={filters} /> : null}
      </div>
    </div>
  );
}

function Hits({ result, filters }: { result: SearchResult; filters: SearchFilters }) {
  const t = useTranslations('search');
  const tTasks = useTranslations('tasks');
  const tCommon = useTranslations('common');
  const labels = useLabels();
  const { rows, more } = useMore(result.items, result.nextCursor, async (cursor: string) => {
    const page = await apiPage<SearchResult>(`/search?${apiParams(filters, cursor).toString()}`);
    return { data: page.data.items, meta: page.meta };
  });
  const status = (hit: SearchHit) =>
    hit.kind !== 'task' || !hit.statusKey
      ? null
      : (
          {
            OPEN: tTasks('status-open'),
            IN_PROGRESS: tCommon('in-progress'),
            FOR_REVIEW: tTasks('for-review'),
            COMPLETED: tTasks('completed'),
            CANCELLED: tTasks('cancelled'),
          } as Record<string, string>
        )[hit.statusKey];
  return (
    <>
      <ul className="flex flex-col gap-2">
        {rows.map((hit) => {
          const Icon = ICONS[hit.kind];
          const card = (
            <>
              <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-fg-muted" />
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 font-medium">{hit.number ? `${hit.number} · ${hit.title}` : hit.title}</p>
                <p className="truncate text-xs text-fg-muted">
                  {[labels.kinds[hit.kind], hit.subtitle, hit.unit].filter(Boolean).join(' · ')}
                </p>
                {hit.snippet ? (
                  <div className="mt-2 rounded-md bg-muted px-3 py-2 text-sm">
                    <p className="text-fg">{hit.snippet}</p>
                    {hit.page ? <p className="mt-1 text-xs font-medium text-fg-brand">{t('open-page', { page: hit.page })}</p> : null}
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                {hit.archivedAt ? (
                  <Badge tone="neutral">
                    <Archive aria-hidden className="size-3" />
                    {t('archived')}
                  </Badge>
                ) : status(hit) ? (
                  <Badge tone="info">{status(hit)}</Badge>
                ) : null}
              </div>
            </>
          );
          return (
            <li key={`${hit.type}:${hit.id}`} data-hit={hit.kind}>
              {hit.href ? (
                <Link
                  href={hit.href}
                  className={cn('flex gap-3 rounded-lg border border-border bg-surface px-4 py-3 hover:border-border-control')}
                >
                  {card}
                </Link>
              ) : (
                <div className="flex gap-3 rounded-lg border border-border bg-surface px-4 py-3">{card}</div>
              )}
            </li>
          );
        })}
      </ul>
      <More more={more} />
      <p className="text-xs text-fg-muted">
        {Object.entries(result.counts)
          .map(([kind, count]) => `${labels.kinds[kind as SearchKind]} ${count}`)
          .join(' · ')}
        {' · '}
        {t('only-visible')}
      </p>
    </>
  );
}
