'use client';
// SA-13 Audit search (frames 316:32260 desktop, 316:32797 phone, sensitive access 316:33273, system
// actor 316:33966, entry detail 345:48555). Filters: period, hotel, module, person (also System and
// each interface), kind of change and a search over process number, person, reason and field (AU-2);
// newest first, 50 at a time with "load more" instead of pages (rule U-10). A row opens its detail
// (AU-3). The Super Admin switches to the access log (AU-4); a hotel director sees his hotels only.
// The export (frames 345:48079, 316:34650; slice 2d-3, EX-1 to EX-4): exactly the filters on screen,
// as Excel or CSV, made in the background; a banner shows its progress, "Cancel" and "Download".
import type { AccessPage, AccessRow, AuditActor, AuditEntryDetail, AuditPage, AuditRow, ExportView } from '@elisapart/core';
import { Download, History, SearchX } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { selectClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar, stickyHeadClass } from '@/components/admin/list-toolbar';
import { More, useMore } from '@/components/admin/more';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { SectionTabs } from '@/components/admin/section-tabs';
import { Sheet } from '@/components/admin/sheet';
import { initials, useEntryText } from '@/components/history/entry-text';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { PickerField } from '@/components/ui/picker';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/label';
import { newId } from '@/lib/ids';
import { formatSize } from '@/lib/upload';
import { apiPage, api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime, formatDay, formatTime } from '@/lib/format';

type Filters = { from: string; to: string; unit: string; module: string; action: string; actor: string; q: string };
type AccessFilters = { from: string; to: string; unit: string; kind: string };
type Unit = { id: string; label: string };

const query = (values: Record<string, string>, cursor?: string) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
  if (cursor) params.set('cursor', cursor);
  const text = params.toString();
  return text ? `?${text}` : '';
};

export function AuditSearch({
  initial,
  units,
  modules,
  actions,
  accessKinds,
  mayViewAs,
}: {
  initial: AuditPage;
  units: Unit[];
  modules: string[];
  actions: string[];
  accessKinds: string[];
  mayViewAs: boolean;
}) {
  const t = useTranslations('audit');
  const tNav = useTranslations('nav');
  const central = initial.reach.central;
  const [tab, setTab] = useState<'changes' | 'access'>('changes');
  const start: Filters = { from: initial.period.from, to: initial.period.to, unit: '', module: '', action: '', actor: '', q: '' };
  const [filters, setFilters] = useState<Filters>(start);
  const [accessFilters, setAccessFilters] = useState<AccessFilters>({ from: start.from, to: start.to, unit: '', kind: '' });
  const period = tab === 'changes' ? filters : accessFilters;
  const [exporting, setExporting] = useState(false);
  const [job, setJob] = useState<ExportView | null>(null);
  useEffect(() => {
    let alive = true;
    api<ExportView | null>('/exports/latest').then(
      (latest) => {
        if (alive && latest) setJob(latest);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  const subtitle = t(central ? 'subtitle-central' : 'subtitle-unit', { from: formatDay(period.from), to: formatDay(period.to) });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tNav('audit-support')}
        subtitle={subtitle}
        actions={
          <Button variant="outline" onClick={() => setExporting(true)}>
            <Download aria-hidden />
            {t('export')}
          </Button>
        }
      />
      <SectionTabs
        label={tNav('audit-support')}
        tabs={[
          { href: '/settings/audit', label: t('tab-audit') },
          ...(mayViewAs ? [{ href: '/settings/view-as', label: tNav('view-as-user') }] : []),
        ]}
        current="/settings/audit"
      />
      {job ? <ExportBanner job={job} onChange={setJob} /> : null}
      {exporting ? (
        <ExportDialog
          kind={tab === 'changes' ? 'audit' : 'audit-access'}
          filters={tab === 'changes' ? filters : accessFilters}
          onClose={() => setExporting(false)}
          onStarted={(started) => {
            setJob(started);
            setExporting(false);
          }}
        />
      ) : null}
      {central ? (
        <div role="group" aria-label={t('title')} className="inline-flex w-fit rounded-sm border border-border p-0.5">
          {(['changes', 'access'] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
              className={cn('h-9 rounded-sm px-3 text-sm', tab === key ? 'bg-primary-subtle font-medium text-fg-brand' : 'text-fg-muted')}
            >
              {t(key === 'changes' ? 'changes' : 'access-log')}
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'changes' ? (
        <Changes
          initial={initial}
          start={start}
          filters={filters}
          setFilters={setFilters}
          units={units}
          central={central}
          modules={modules}
          actions={actions}
        />
      ) : (
        <AccessLog filters={accessFilters} setFilters={setAccessFilters} units={units} kinds={accessKinds} />
      )}
      <p className="text-xs text-fg-muted">
        {central ? t('nobody-can-change-or-delete') : t('note-unit')}
        {tab === 'access' ? ` ${t('every-access-to-salary-payroll')}` : ''}
      </p>
    </div>
  );
}

function useModuleName() {
  const t = useTranslations('audit');
  const tModules = useTranslations('modules');
  return (key: string) =>
    t.has(`module-${key}` as never) ? t(`module-${key}` as never) : tModules.has(key as never) ? tModules(key as never) : key;
}

function PeriodFields<T extends { from: string; to: string }>({ value, onChange }: { value: T; onChange: (next: T) => void }) {
  const t = useTranslations('audit');
  return (
    <>
      <Field label={t('from')} htmlFor="audit-from">
        <DateField id="audit-from" value={value.from} max={value.to} onChange={(from) => onChange({ ...value, from })} />
      </Field>
      <Field label={t('to')} htmlFor="audit-to">
        <DateField id="audit-to" value={value.to} min={value.from} onChange={(to) => onChange({ ...value, to })} />
      </Field>
    </>
  );
}

const realDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

function Changes({
  initial,
  start,
  filters,
  setFilters,
  units,
  central,
  modules,
  actions,
}: {
  initial: AuditPage;
  start: Filters;
  filters: Filters;
  setFilters: (next: Filters) => void;
  units: Unit[];
  central: boolean;
  modules: string[];
  actions: string[];
}) {
  const t = useTranslations('audit');
  const tHistory = useTranslations('history');
  const text = useEntryText();
  const moduleName = useModuleName();
  const [search, setSearch] = useState(filters.q);
  const [loaded, setLoaded] = useState<{ key: string; page: AuditPage; next: string | null } | null>({
    key: JSON.stringify(start),
    page: initial,
    next: initial.nextCursor,
  });
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const key = JSON.stringify(filters);
  const ready = realDay(filters.from) && realDay(filters.to);

  useEffect(() => {
    if (!ready || loaded?.key === key) return;
    let alive = true;
    apiPage<AuditPage>(`/audit${query(filters)}`).then(
      (answer) => {
        if (!alive) return;
        setFailed(false);
        setLoaded({ key, page: answer.data, next: answer.meta.nextCursor ?? null });
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [key, ready, filters, loaded?.key]);

  const [actor, setActor] = useState<{ id: string; label: string } | null>(null);
  const loadActors = async (q: string) => {
    const list = await api<AuditActor[]>(`/audit/actors${query({ from: filters.from, to: filters.to, unit: filters.unit, q })}`);
    return {
      items: list.map((item) => ({ id: item.value, label: item.label, sub: item.kind === 'INTERFACE' ? tHistory('interface') : null })),
      nextCursor: null,
    };
  };

  const page = loaded?.page;
  const { rows, more } = useMore(page?.entries ?? [], loaded?.next ?? null, async (cursor) => {
    const answer = await apiPage<AuditPage>(`/audit${query(filters, cursor)}`);
    return { data: answer.data.entries, meta: answer.meta };
  });
  const unitName = (id: string | null) => (id ? (units.find((unit) => unit.id === id)?.label ?? '—') : t('group'));
  const recordText = (row: AuditRow) => {
    const kind = text.entityLabel(row.record.type);
    return row.record.label ? `${kind} · ${row.record.label}` : kind;
  };
  const changeText = (row: AuditRow) =>
    row.changes.length > 0
      ? row.changes.map((change) => text.changeText(change, row.names, row.entity)).join(' · ')
      : text.actionLabel(row.action);
  const filtered = JSON.stringify({ ...filters, from: '', to: '' }) !== JSON.stringify({ ...start, from: '', to: '' });

  return (
    <>
      <ListToolbar>
        <form
          role="search"
          className="grid gap-3 md:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))] lg:grid-cols-[minmax(0,2fr)_repeat(6,minmax(0,1fr))] lg:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            setFilters({ ...filters, q: search.trim() });
          }}
        >
          <Field label={t('search')} htmlFor="audit-q">
            <Input
              id="audit-q"
              type="search"
              placeholder={t('search-placeholder')}
              value={search}
              maxLength={100}
              onChange={(event) => setSearch(event.target.value)}
            />
          </Field>
          <PeriodFields value={filters} onChange={setFilters} />
          <Field label={t('filter-hotel')} htmlFor="audit-unit">
            <select
              id="audit-unit"
              className={selectClass}
              value={filters.unit}
              onChange={(e) => {
                setActor(null);
                setFilters({ ...filters, unit: e.target.value, actor: '' });
              }}
            >
              <option value="">{t('all-hotels')}</option>
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.label}
                </option>
              ))}
              {central ? <option value="group">{t('group-level')}</option> : null}
            </select>
          </Field>
          <Field label={t('filter-module')} htmlFor="audit-module">
            <select
              id="audit-module"
              className={selectClass}
              value={filters.module}
              onChange={(e) => setFilters({ ...filters, module: e.target.value })}
            >
              <option value="">{t('all-modules')}</option>
              {modules.map((module) => (
                <option key={module} value={module}>
                  {moduleName(module)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('filter-person')} htmlFor="audit-actor">
            <PickerField
              id="audit-actor"
              value={filters.actor && actor ? actor : null}
              title={t('filter-person')}
              placeholder={t('all-people')}
              clearable
              load={loadActors}
              onChange={(item) => {
                setActor(item ? { id: item.id, label: item.label } : null);
                setFilters({ ...filters, actor: item?.id ?? '' });
              }}
            />
          </Field>
          <Field label={t('filter-change')} htmlFor="audit-action">
            <select
              id="audit-action"
              className={selectClass}
              value={filters.action}
              onChange={(e) => setFilters({ ...filters, action: e.target.value })}
            >
              <option value="">{t('all-changes')}</option>
              {actions.map((action) => (
                <option key={action} value={action}>
                  {text.actionLabel(action)}
                </option>
              ))}
            </select>
          </Field>
        </form>
      </ListToolbar>

      {failed ? <Alert tone="danger" title={t('load-failed')} /> : null}
      {page ? (
        <p className="text-sm text-fg-muted" aria-live="polite">
          {page.more ? t('more-than', { total: page.total }) : t('count', { total: page.total })}
        </p>
      ) : null}

      <Panel>
        {page && rows.length === 0 ? (
          <ListEmpty
            icon={filtered ? SearchX : History}
            title={t('empty')}
            action={
              filtered ? (
                <Button
                  variant="outline"
                  size="small"
                  onClick={() => {
                    setSearch('');
                    setFilters({ ...start, from: filters.from, to: filters.to });
                  }}
                >
                  {t('reset-filters')}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        <table className={cn('hidden w-full text-sm', rows.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('col-time')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-person')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-hotel')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-record')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-change')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-reason')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <ClickableRow key={row.id} onOpen={() => setOpen(row.id)}>
                <td className="px-3 py-3 whitespace-nowrap">
                  <button type="button" className="text-start text-fg-brand hover:underline" onClick={() => setOpen(row.id)}>
                    {formatDate(new Date(row.at))}, {formatTime(new Date(row.at))}
                  </button>
                </td>
                <td className="px-3 py-3">{text.actorText(row)}</td>
                <td className="px-3 py-3 text-fg-muted">{unitName(row.unitId)}</td>
                <td className="px-3 py-3">{recordText(row)}</td>
                <td className="max-w-80 px-3 py-3 text-fg-muted">
                  <span className="line-clamp-2">{changeText(row)}</span>
                </td>
                <td className="px-3 py-3 text-fg-muted">{row.reason ?? '—'}</td>
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {rows.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => setOpen(row.id)}
                className="flex w-full items-start gap-3 rounded-md border border-border px-4 py-3 text-start"
              >
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-primary-subtle text-xs font-semibold text-fg-brand"
                >
                  {row.actor.kind === 'USER' ? initials(row.actor.label) : <History className="size-4" />}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="text-xs text-fg-muted">
                    {formatTime(new Date(row.at))} · {formatDate(new Date(row.at))} · {text.actorText(row)}
                  </span>
                  <span className="truncate text-sm font-medium">{recordText(row)}</span>
                  <span className="line-clamp-2 text-sm text-fg-muted">{changeText(row)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <More more={more} />
      </Panel>
      {open ? <EntrySheet id={open} unitName={unitName} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function EntrySheet({ id, unitName, onClose }: { id: string; unitName: (id: string | null) => string; onClose: () => void }) {
  const t = useTranslations('audit');
  const tHistory = useTranslations('history');
  const tCommon = useTranslations('common');
  const text = useEntryText();
  const moduleName = useModuleName();
  const [entry, setEntry] = useState<AuditEntryDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api<AuditEntryDetail>(`/audit/${id}`).then(
      (answer) => {
        if (alive) setEntry(answer);
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [id]);
  const row = (label: string, value: string | null) =>
    value ? (
      <div className="flex flex-col gap-0.5">
        <dt className="text-xs text-fg-muted">{label}</dt>
        <dd className="text-sm break-words">{value}</dd>
      </div>
    ) : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={t('entry')}
      subtitle={entry ? `${formatDateTime(new Date(entry.at))} · ${unitName(entry.unitId)}` : undefined}
      closeLabel={tCommon('close')}
      onSubmit={onClose}
      footer={
        <>
          {entry?.openHref ? (
            <Link href={entry.openHref} className={buttonVariants({ variant: 'outline' })}>
              {t('open-record')}
            </Link>
          ) : null}
          <Button type="submit">{tCommon('close')}</Button>
        </>
      }
    >
      {failed ? <Alert tone="danger" title={t('load-failed')} /> : null}
      {entry ? (
        <dl className="flex flex-col gap-3">
          {row(t('detail-person'), [text.actorText(entry), ...text.extras(entry)].join(' · '))}
          {row(t('detail-record'), `${text.entityLabel(entry.record.type)}${entry.record.label ? ` · ${entry.record.label}` : ''}`)}
          {entry.entity !== entry.rootType
            ? row(
                t('detail-part'),
                `${text.entityLabel(entry.entity)}${entry.names[entry.entityId] ? ` · ${entry.names[entry.entityId]}` : ''}`,
              )
            : null}
          {row(t('detail-module'), moduleName(entry.module))}
          {row(t('detail-kind'), text.actionLabel(entry.action))}
          {row(t('detail-process'), entry.processNumber)}
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-fg-muted">{t('detail-changes')}</dt>
            {entry.changes.length === 0 ? <dd className="text-sm">{t('no-fields')}</dd> : null}
            {entry.changes.map((change) => (
              <dd key={change.field} className="rounded-sm bg-muted/50 p-2 text-sm">
                <p className="font-medium">{text.fieldLabel(change.field)}</p>
                {change.hidden ? (
                  <p className="text-fg-muted">{tHistory('changed-hidden')}</p>
                ) : (
                  <>
                    <p>
                      {t('detail-old')}: {text.valueText(change.old, entry.names)}
                    </p>
                    <p>
                      {t('detail-new')}: {text.valueText(change.new, entry.names)}
                    </p>
                  </>
                )}
              </dd>
            ))}
          </div>
          {row(t('detail-reason'), entry.reason)}
          <p className="text-xs text-fg-muted">{t('hidden-note')}</p>
        </dl>
      ) : null}
    </Sheet>
  );
}

function AccessLog({
  filters,
  setFilters,
  units,
  kinds,
}: {
  filters: AccessFilters;
  setFilters: (next: AccessFilters) => void;
  units: Unit[];
  kinds: string[];
}) {
  const t = useTranslations('audit');
  const tFields = useTranslations('fields');
  const text = useEntryText();
  const [loaded, setLoaded] = useState<{ key: string; page: AccessPage; next: string | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify(filters);
  const ready = realDay(filters.from) && realDay(filters.to);
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    apiPage<AccessPage>(`/audit/access-log${query(filters)}`).then(
      (answer) => {
        if (!alive) return;
        setFailed(false);
        setLoaded({ key, page: answer.data, next: answer.meta.nextCursor ?? null });
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [key, ready, filters]);
  const page = loaded?.page;
  const { rows, more } = useMore(page?.rows ?? [], loaded?.next ?? null, async (cursor) => {
    const answer = await apiPage<AccessPage>(`/audit/access-log${query(filters, cursor)}`);
    return { data: answer.data.rows, meta: answer.meta };
  });
  const kindName = (kind: string) => t(`kind-${kind.toLowerCase().replace(/_/g, '-')}` as never);
  const fieldName = (key: string | null) =>
    key && tFields.has(key.replace(/\./g, '-') as never) ? tFields(key.replace(/\./g, '-') as never) : key;
  const unitName = (id: string | null) => (id ? (units.find((unit) => unit.id === id)?.label ?? '—') : t('group'));
  const what = (row: AccessRow) =>
    [
      row.record ? `${text.entityLabel(row.record.type)}${row.record.label ? ` · ${row.record.label}` : ''}` : null,
      row.subject ? t('whose', { name: row.subject }) : null,
      fieldName(row.fieldKey),
    ]
      .filter(Boolean)
      .join(' · ') || '—';
  const how = (row: AccessRow) =>
    [
      kindName(row.kind),
      row.viewAs ? t('via-view-as') : null,
      row.support ? t('via-support') : null,
      row.viaDelegation ? t('via-delegation') : null,
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <>
      <ListToolbar>
        <div className="grid gap-3 md:grid-cols-4 md:items-end">
          <PeriodFields value={filters} onChange={setFilters} />
          <Field label={t('filter-hotel')} htmlFor="access-unit">
            <select
              id="access-unit"
              className={selectClass}
              value={filters.unit}
              onChange={(e) => setFilters({ ...filters, unit: e.target.value })}
            >
              <option value="">{t('all-hotels')}</option>
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.label}
                </option>
              ))}
              <option value="group">{t('group-level')}</option>
            </select>
          </Field>
          <Field label={t('filter-access')} htmlFor="access-kind">
            <select
              id="access-kind"
              className={selectClass}
              value={filters.kind}
              onChange={(e) => setFilters({ ...filters, kind: e.target.value })}
            >
              <option value="">{t('all-accesses')}</option>
              {kinds.map((kind) => (
                <option key={kind} value={kind}>
                  {kindName(kind)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </ListToolbar>
      {failed ? <Alert tone="danger" title={t('load-failed')} /> : null}
      {page ? (
        <p className="text-sm text-fg-muted" aria-live="polite">
          {page.more ? t('more-than', { total: page.total }) : t('count', { total: page.total })}
        </p>
      ) : null}
      <Panel>
        {page && rows.length === 0 ? <ListEmpty icon={History} title={t('empty')} /> : null}
        <table className={cn('hidden w-full text-sm', rows.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('col-time')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-person')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-hotel')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-record')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-access')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-border">
                <td className="px-3 py-3 whitespace-nowrap">
                  {formatDate(new Date(row.at))}, {formatTime(new Date(row.at))}
                </td>
                <td className="px-3 py-3">{row.person.label}</td>
                <td className="px-3 py-3 text-fg-muted">{unitName(row.unitId)}</td>
                <td className="px-3 py-3">{what(row)}</td>
                <td className="px-3 py-3 text-fg-muted">{how(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {rows.map((row) => (
            <li key={row.id} className="rounded-md border border-border px-4 py-3">
              <p className="text-xs text-fg-muted">
                {formatTime(new Date(row.at))} · {formatDate(new Date(row.at))} · {row.person.label}
              </p>
              <p className="text-sm font-medium">{what(row)}</p>
              <p className="text-sm text-fg-muted">{how(row)}</p>
            </li>
          ))}
        </ul>
        <More more={more} />
      </Panel>
    </>
  );
}

function ExportDialog({
  kind,
  filters,
  onClose,
  onStarted,
}: {
  kind: 'audit' | 'audit-access';
  filters: Record<string, string>;
  onClose: () => void;
  onStarted: (job: ExportView) => void;
}) {
  const t = useTranslations('audit');
  const tCommon = useTranslations('common');
  const [format, setFormat] = useState<'XLSX' | 'CSV'>('XLSX');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function start() {
    setBusy(true);
    setProblem(null);
    try {
      const wanted = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
      onStarted(await api<ExportView>(`/exports/${newId()}`, { method: 'PUT', body: { kind, format, filters: wanted } }));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'EXPORT_TOO_LARGE')
        setProblem(t('export-too-large', { max: error.details[0]?.message ?? '' }));
      else if (error instanceof ApiError && error.code === 'EXPORT_RUNNING') setProblem(t('export-running-already'));
      else setProblem(t('load-failed'));
    } finally {
      setBusy(false);
    }
  }
  const range = { from: formatDay(filters.from ?? ''), to: formatDay(filters.to ?? '') };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('export-title')}
      closeLabel={tCommon('close')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button disabled={busy} onClick={() => void start()}>
            {t('export-start')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-export-dialog>
        <p className="text-sm text-fg-muted">{t('export-subtitle')}</p>
        <div className="flex flex-col gap-1">
          <p className="text-xs text-fg-muted">{t('export-what')}</p>
          <p className="text-sm font-medium">{t(kind === 'audit' ? 'export-changes' : 'export-access', range)}</p>
          <p className="text-xs text-fg-muted">{t('export-filters-note')}</p>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t('format')}</legend>
          {(['XLSX', 'CSV'] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 text-sm">
              <input type="radio" name="export-format" value={value} checked={format === value} onChange={() => setFormat(value)} />
              {t(value === 'XLSX' ? 'format-xlsx' : 'format-csv')}
            </label>
          ))}
        </fieldset>
        <p className="text-xs text-fg-muted">{t('export-note')}</p>
        {problem ? <Alert tone="danger" title={problem} /> : null}
      </div>
    </Dialog>
  );
}

function ExportBanner({ job, onChange }: { job: ExportView; onChange: (job: ExportView | null) => void }) {
  const t = useTranslations('audit');
  const locale = useLocale();
  const running = job.state === 'QUEUED' || job.state === 'RUNNING';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      api<ExportView>(`/exports/${job.id}`, { background: true }).then(onChange, () => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [running, job.id, onChange]);
  async function cancel() {
    onChange(await api<ExportView>(`/exports/${job.id}/cancel`, { method: 'POST', body: {} }).catch(() => job));
  }
  const share = job.rowsTotal ? Math.min(100, Math.round((job.rowsDone / job.rowsTotal) * 100)) : 0;
  if (running) {
    return (
      <div className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4" data-export="running" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium">{t(job.state === 'QUEUED' ? 'export-queued' : 'export-running')}</p>
          <Button size="small" variant="outline" onClick={() => void cancel()}>
            {t('export-cancel')}
          </Button>
        </div>
        <div
          className="h-2 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuenow={share}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="h-full bg-primary" style={{ width: `${share}%` }} />
        </div>
        <p className="text-xs text-fg-muted">{t('export-progress', { done: job.rowsDone, total: job.rowsTotal ?? 0 })}</p>
      </div>
    );
  }
  if (job.state === 'READY') {
    return (
      <Alert tone="success" title={t('export-ready')}>
        <div className="flex flex-wrap items-center gap-3" data-export="ready">
          <span>
            {t('export-ready-text', {
              name: job.fileName ?? '',
              size: formatSize(job.sizeBytes ?? 0, locale),
              date: job.expiresAt ? formatDay(job.expiresAt.slice(0, 10)) : '',
            })}
          </span>
          <a href={`/api/v1/exports/${job.id}/content`} className={buttonVariants({ size: 'small' })}>
            {t('export-download')}
          </a>
          <button type="button" className="text-sm underline" onClick={() => onChange(null)}>
            {t('export-dismiss')}
          </button>
        </div>
      </Alert>
    );
  }
  if (job.state === 'FAILED') {
    return (
      <Alert tone="danger" title={t('export-failed')}>
        {t('export-failed-text')}
      </Alert>
    );
  }
  if (job.state === 'CANCELLED') return <Alert tone="neutral" title={t('export-cancelled')} />;
  return null;
}
