'use client';
// SA-09 Templates (frames 313:19618 desktop, 313:20150 phone, locked 313:20651, hotel-specific 313:21383,
// edited 313:22047, create 339:41257; slice 2e part 1, TP-1 to TP-6). Central templates on "Master data"
// for the system administration, a hotel's own on "Hotel settings" for its director. Task and checklist
// templates (D-2). Who a template belongs to and its lock are two marks (D-3; the audit found them mixed
// in one column). The content editor has no frame: it is built from the shared parts (D-4).
import type { TemplateKind, TemplateList, TemplateRow } from '@elisapart/core';
import { ClipboardList, FileText, Plus, SearchX } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { selectClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar, stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Pagination } from '@/components/admin/pagination';
import { Panel } from '@/components/admin/panel';
import { CentralDataTabs } from '@/components/admin/central-data-tabs';
import { SectionTabs } from '@/components/admin/section-tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { setPaging } from '@/lib/paging';
import { CreateSheet, OwnerMarks, TemplateSheet, UseBadge } from './template-sheets';

type Mode = 'central' | 'local';
type Query = { kind?: string; unit?: string; q?: string; status?: string; page: number; limit: number };
type Hotel = { id: string; shortName: string };

export function TemplatesPage({
  mode,
  list,
  query,
  hotel,
  units,
  languagesTab = false,
}: {
  mode: Mode;
  list: TemplateList;
  query: Query;
  /** Local mode: the hotel the page is about. */
  hotel: Hotel | null;
  /** Central mode: hotels for the filter. */
  units: Hotel[];
  /** Central mode, slice 2g: "Languages" beside this page. */
  languagesTab?: boolean;
}) {
  const t = useTranslations('templates');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const [search, setSearch] = useState(query.q ?? '');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const base = mode === 'central' ? '/settings/templates' : '/admin/templates';

  function urlOf(change: Partial<Query>) {
    const next = { ...query, page: 1, ...change };
    const params = new URLSearchParams();
    if (next.kind) params.set('kind', next.kind);
    if (next.unit) params.set('unit', next.unit);
    if (next.q) params.set('q', next.q);
    if (next.status && next.status !== 'active') params.set('status', next.status);
    const suffix = setPaging(params, next.page, next.limit).toString();
    return suffix ? `${base}?${suffix}` : base;
  }
  const go = (change: Partial<Query>) => router.push(urlOf(change));
  const filtered = Boolean(query.q || query.kind || query.unit || (query.status && query.status !== 'active'));
  const mayCreate = mode === 'central' ? list.may.central : Boolean(hotel && list.may.localUnits.includes(hotel.id));
  const kindName = (kind: TemplateKind) => t(kind === 'TASK' ? 'kind-task' : 'kind-checklist');
  const applies = (row: TemplateRow) => (row.unit ? row.unit.shortName : t('all-hotels-applies'));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={mode === 'central' ? t('title') : tNav('hotel-settings')}
        subtitle={mode === 'central' ? t('subtitle-central') : hotel ? t('subtitle-local', { hotel: hotel.shortName }) : undefined}
        actions={
          mayCreate ? (
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden />
              {t('create')}
            </Button>
          ) : null
        }
      />
      {mode === 'central' ? (
        <CentralDataTabs current="/settings/templates" masterData templates languages={languagesTab} />
      ) : (
        <SectionTabs
          label={tNav('hotel-settings')}
          tabs={[
            { href: '/admin/master-data', label: tNav('local-master-data-tab') },
            { href: '/admin/templates', label: t('title') },
          ]}
          current={base}
        />
      )}
      <ListToolbar>
        <form
          role="search"
          className="grid gap-3 md:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]"
          onSubmit={(event) => {
            event.preventDefault();
            go({ q: search.trim() || undefined });
          }}
        >
          <Input
            type="search"
            aria-label={t('search')}
            placeholder={t('search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label={t('kind')}
            className={selectClass}
            value={query.kind ?? ''}
            onChange={(e) => go({ kind: e.target.value || undefined })}
          >
            <option value="">{t('all-kinds')}</option>
            <option value="TASK">{t('kind-task')}</option>
            <option value="CHECKLIST">{t('kind-checklist')}</option>
          </select>
          {mode === 'central' ? (
            <select
              aria-label={t('hotel')}
              className={selectClass}
              value={query.unit ?? ''}
              onChange={(e) => go({ unit: e.target.value || undefined })}
            >
              <option value="">{t('all-hotels')}</option>
              <option value="central">{t('central-only')}</option>
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.shortName}
                </option>
              ))}
            </select>
          ) : (
            <span className="hidden md:block" />
          )}
          <select
            aria-label={tCommon('status')}
            className={selectClass}
            value={query.status ?? 'active'}
            onChange={(e) => go({ status: e.target.value })}
          >
            <option value="active">{t('active')}</option>
            <option value="inactive">{t('inactive')}</option>
          </select>
        </form>
      </ListToolbar>

      <Panel>
        {list.templates.length === 0 ? (
          <ListEmpty
            icon={filtered ? SearchX : ClipboardList}
            title={filtered ? t('empty-filtered') : t('empty')}
            action={
              filtered ? (
                <Button
                  variant="outline"
                  size="small"
                  onClick={() => {
                    setSearch('');
                    go({ q: undefined, kind: undefined, unit: undefined, status: undefined });
                  }}
                >
                  {t('reset-filters')}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        <table className={cn('hidden w-full text-sm', list.templates.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('col-template')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-kind')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-applies')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-lock')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-version')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-changed')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {list.templates.map((row) => (
              <ClickableRow key={row.id} onOpen={() => setOpen(row.id)}>
                <td className="px-3 py-3">
                  <button type="button" className="text-start font-medium text-fg-brand hover:underline" onClick={() => setOpen(row.id)}>
                    {row.name}
                  </button>
                  {row.items !== null ? <p className="text-xs text-fg-muted">{t('items-count', { count: row.items })}</p> : null}
                </td>
                <td className="px-3 py-3 text-fg-muted">{kindName(row.kind)}</td>
                <td className="px-3 py-3">
                  <OwnerMarks row={row} />
                  <span className="ms-2 text-fg-muted">{applies(row)}</span>
                </td>
                <td className="px-3 py-3">
                  <UseBadge use={row.use} />
                </td>
                <td className="px-3 py-3 text-fg-muted">{row.currentVersion}</td>
                <td className="px-3 py-3 text-fg-muted">
                  {t('changed-by', { date: formatDate(new Date(row.updatedAt)), name: row.updatedBy })}
                </td>
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {list.templates.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => setOpen(row.id)}
                className="flex w-full items-center gap-3 rounded-md border border-border px-4 py-3 text-start"
              >
                <FileText aria-hidden className="size-5 shrink-0 text-fg-brand" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{row.name}</span>
                  <span className="truncate text-xs text-fg-muted">
                    {kindName(row.kind)} · {applies(row)} · v{row.currentVersion}
                  </span>
                </span>
                <UseBadge use={row.use} />
              </button>
            </li>
          ))}
        </ul>
        <Pagination
          page={list.pagination.page}
          limit={list.pagination.limit}
          total={list.pagination.total}
          hrefFor={(p, l) => urlOf({ page: p, limit: l })}
        />
      </Panel>
      <p className="text-xs text-fg-muted">{t('rule')}</p>

      {open ? (
        <TemplateSheet
          id={open}
          mode={mode}
          hotel={hotel}
          onClose={() => setOpen(null)}
          onChanged={() => router.refresh()}
          onOpen={(id) => setOpen(id)}
        />
      ) : null}
      {creating ? (
        <CreateSheet
          mode={mode}
          hotel={hotel}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            router.refresh();
            setOpen(id);
          }}
        />
      ) : null}
    </div>
  );
}
