'use client';
// COM-24 Archive. Closed records leave the daily lists and stay here, read as their own rule allows
// (AR-2): today closed tasks, newest closed first; kind, year and keyword in the address; the pager
// (U-2); cards on every width. States: nothing archived, nothing found for the filters.
import type { ArchiveList as ArchiveData, ArchiveRow } from '@elisapart/core';
import { Archive, ChevronRight, SearchX } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { selectClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Pagination } from '@/components/admin/pagination';
import { Badge } from '@/components/admin/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatDate } from '@/lib/format';
import { setPaging } from '@/lib/paging';

interface Query {
  kind: 'task' | null;
  year: number | null;
  q: string | null;
}

export function ArchiveList({ list, query }: { list: ArchiveData; query: Query }) {
  const t = useTranslations('archive');
  const tTasks = useTranslations('tasks');
  const router = useRouter();
  const [search, setSearch] = useState(query.q ?? '');
  const { page, limit, total } = list.pagination;
  const href = (next: Partial<Query>, p = 1, l = limit) => {
    const merged = { ...query, ...next };
    const params = new URLSearchParams();
    if (merged.kind) params.set('kind', merged.kind);
    if (merged.year) params.set('year', String(merged.year));
    if (merged.q) params.set('q', merged.q);
    const suffix = setPaging(params, p, l).toString();
    return suffix ? `/archive?${suffix}` : '/archive';
  };
  const filtered = Boolean(query.kind || query.year || query.q);
  const status = (row: ArchiveRow) => (row.status === 'COMPLETED' ? tTasks('completed') : tTasks('cancelled'));

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t('title')} subtitle={t('subtitle', { count: total })} />
      <ListToolbar>
        <form
          role="search"
          className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-center"
          onSubmit={(event) => {
            event.preventDefault();
            router.push(href({ q: search.trim() || null }));
          }}
        >
          <Input
            type="search"
            aria-label={t('keyword')}
            placeholder={t('keyword')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label={t('kind')}
            className={selectClass}
            value={query.kind ?? ''}
            onChange={(e) => router.push(href({ kind: e.target.value === 'task' ? 'task' : null }))}
          >
            <option value="">{t('kind-all')}</option>
            <option value="task">{t('kind-task')}</option>
          </select>
          <select
            aria-label={t('year')}
            className={selectClass}
            value={query.year ?? ''}
            onChange={(e) => router.push(href({ year: e.target.value ? Number(e.target.value) : null }))}
          >
            <option value="">{t('year-all')}</option>
            {list.years.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
        </form>
      </ListToolbar>

      {list.items.length === 0 ? (
        filtered ? (
          <ListEmpty
            on="page"
            icon={SearchX}
            title={t('empty-filtered')}
            action={
              <Button variant="outline" onClick={() => router.push('/archive')}>
                {t('reset-filters')}
              </Button>
            }
          />
        ) : (
          <ListEmpty on="page" icon={Archive} title={t('empty')} text={t('empty-text')} />
        )
      ) : null}
      <ul className="flex flex-col gap-2 empty:hidden">
        {list.items.map((row) => (
          <li key={row.id} data-archived={row.id}>
            <Link
              href={row.href}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-surface px-4 py-3 hover:border-border-control"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="line-clamp-2 font-medium">{row.title}</p>
                <p className="truncate text-xs text-fg-muted">
                  {row.number} · {t('kind-task')} · {row.unit} · {t('closed-on', { date: formatDate(new Date(row.closedAt)) })}
                </p>
              </div>
              <Badge tone="neutral">{status(row)}</Badge>
              <ChevronRight aria-hidden className="size-4 text-fg-muted" />
            </Link>
          </li>
        ))}
      </ul>
      <Pagination on="page" page={page} limit={limit} total={total} hrefFor={(p, l) => href({}, p, l)} />
    </div>
  );
}
