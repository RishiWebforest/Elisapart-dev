'use client';
// SA-08 Central master data and ADM-79 Local master data: one screen in two forms. Central: the values
// of a list for all hotels, with the hotels' local additions and their review. Local: the central values
// a hotel works with (read-only there) and the values it added for itself. States: list with filters
// and sorting, phone cards, add value, value sheet (rename, English name, synonyms, mapping), deactivate
// with "used in" and replacement, deactivated value with reactivate, "to review", review with its three
// outcomes. Left for later slices: the tabs beside it (templates, forms, languages; emergency
// authorisations, data import), telling the hotel about a review (2b).
import type { MasterListsView, MasterValueDetail, MasterValueList, MasterValueRow } from '@elisapart/core';
import { ArrowRight, ListTree, Plus, SearchX } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { PickerField, type PickLoader } from '@/components/ui/picker';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { checkClass, Choices, noErrors, selectClass, SheetFooter, textareaClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar, stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { textIn } from '@/lib/text-in';
import { CentralDataTabs } from '@/components/admin/central-data-tabs';
import { HotelSettingsTabs } from '@/components/admin/hotel-settings-tabs';
import { Pagination } from '@/components/admin/pagination';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { HistoryButton } from '@/components/history/history-panel';
import { DocumentTypeRules } from '@/components/files/document-type-rules';
import { WorkingTimeValues } from './working-time-values';
import { SortHeading, SortSelect } from '@/components/admin/sort';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api, apiPage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { newId } from '@/lib/ids';
import { masterdataErrors } from '@/lib/masterdata-errors';
import { setPaging } from '@/lib/paging';

export type Mode = 'central' | 'local';
type Status = 'active' | 'deactivated' | 'to-review';

interface Query {
  list: string | null;
  status?: Status;
  q?: string;
  sort?: string;
  page: number;
  limit: number;
}

interface Hotel {
  id: string;
  shortName: string;
}

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * Reads one part of the active central values of a list, for "mapped to", "replaced by" and "merge
 * into" (picker COM-30). The list of values pages; the marker is the page that comes next.
 */
function centralLoader(listKey: string, without?: string): PickLoader {
  return async (q, cursor) => {
    const page = Number(cursor ?? 1) || 1;
    const params = new URLSearchParams({ status: 'active', sort: 'origin', limit: '20', page: String(page) });
    if (q) params.set('q', q);
    const answer = await apiPage<{ items: MasterValueRow[] }>(`/master-lists/${listKey}/values?${params.toString()}`);
    const { total = 0, limit = 20 } = answer.meta.pagination ?? {};
    return {
      items: answer.data.items
        .filter((value) => value.origin === 'CENTRAL' && value.id !== without)
        .map((value) => ({ id: value.id, label: value.label, sub: value.labelEn })),
      nextCursor: page * limit < total ? String(page + 1) : null,
    };
  };
}

export function MasterData({
  mode,
  lists,
  values,
  query,
  hotel,
  templatesTab = false,
  languagesTab = false,
  importTab = false,
}: {
  mode: Mode;
  lists: MasterListsView;
  values: MasterValueList | null;
  query: Query;
  hotel: Hotel | null;
  /** Slice 2e: "Templates" beside this page, for who keeps them. */
  templatesTab?: boolean;
  /** Slice 2g: "Languages" beside this page, for who sets central settings. */
  languagesTab?: boolean;
  /** Slice 2g: "Data import" beside the hotel's own list values, for who may import. */
  importTab?: boolean;
}) {
  const t = useTranslations('masterdata');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const [search, setSearch] = useState(query.q ?? '');
  const [adding, setAdding] = useState(false);
  const [opened, setOpened] = useState<MasterValueRow | null>(null);

  const base = mode === 'central' ? '/settings/master-data' : '/admin/master-data';
  const generic = lists.lists.filter((list) => list.storage === 'GENERIC');
  const elsewhere = lists.lists.filter((list) => list.storage === 'OWN_TABLE' && list.screen);
  const listName = (list: { label: { de: string; en: string } }) => textIn(list.label, locale);
  const current = generic.find((list) => list.key === query.list) ?? null;
  const mayAdd = mode === 'central' ? lists.may.central : Boolean(values?.may.local && current?.allowsLocal);

  function urlOf(change: Partial<Query>) {
    const next = { ...query, page: 1, ...change };
    const params = new URLSearchParams();
    if (next.list && next.list !== generic[0]?.key) params.set('list', next.list);
    if (next.status) params.set('status', next.status);
    if (next.q) params.set('q', next.q);
    if (next.sort && next.sort !== 'name') params.set('sort', next.sort);
    const suffix = setPaging(params, next.page, next.limit).toString();
    return suffix ? `${base}?${suffix}` : base;
  }
  const go = (change: Partial<Query>) => router.push(urlOf(change));
  const filtered = Boolean(query.q || query.status);
  const resetFilters = () => {
    setSearch('');
    go({ q: undefined, status: undefined });
  };

  const originOf = (value: MasterValueRow) =>
    value.origin === 'CENTRAL'
      ? t('origin-central')
      : mode === 'local'
        ? t('origin-local-plain')
        : t('origin-local', { hotel: value.unit?.shortName ?? '' });
  const status = (value: MasterValueRow): { tone: BadgeTone; label: string } =>
    !value.active
      ? { tone: 'neutral', label: t('status-deactivated') }
      : value.reviewStatus === 'PENDING'
        ? { tone: 'warning', label: t('local-to-review') }
        : { tone: 'success', label: t('status-active') };
  const usedOf = (value: MasterValueRow) => {
    const used = t('used-count', { count: value.used });
    return value.active || !value.deactivatedAt ? used : t('used-until', { used, date: formatDate(new Date(value.deactivatedAt)) });
  };
  /** The synonyms column of the central screen also names the hotels' local values mapped to the value. */
  const synonymsOf = (value: MasterValueRow) =>
    [
      ...value.synonyms,
      ...(mode === 'central'
        ? value.mappedLocals
            .filter((local) => local.active)
            .map((local) => t('local-synonym', { name: local.label, hotel: local.unitShortName }))
        : []),
    ].join(', ') || '—';
  const sortColumns = [
    { name: 'name', label: t('col-name') },
    { name: 'origin', label: t('col-origin') },
    { name: 'status', label: tCommon('status') },
  ];
  const items = values?.items ?? [];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={mode === 'central' ? t('title-central') : tNav('hotel-settings')}
        subtitle={
          mode === 'central' ? t('central-terms-apply-to-all') : hotel ? t('subtitle-local', { hotel: hotel.shortName }) : undefined
        }
        actions={
          mayAdd && current ? (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              {mode === 'central' ? t('add-value') : t('add-local-value')}
            </Button>
          ) : null
        }
      />
      {mode === 'central' ? (
        <CentralDataTabs current="/settings/master-data" masterData templates={templatesTab} languages={languagesTab} />
      ) : (
        <HotelSettingsTabs current="/admin/master-data" masterData templates={templatesTab} imports={importTab} />
      )}
      {mode === 'local' ? <p className="max-w-3xl text-sm text-fg-muted">{t('add-a-local-value-only')}</p> : null}
      {mode === 'local' && !hotel ? <Alert tone="info" title={t('no-hotel')} /> : null}
      {mode === 'central' && values && values.counts.toReview > 0 && query.status !== 'to-review' ? (
        <Alert tone="warning" title={t('to-review-banner', { count: values.counts.toReview })}>
          <Link href={urlOf({ status: 'to-review', q: undefined })} className="font-medium underline-offset-4 hover:underline">
            {t('show-to-review')}
          </Link>
        </Alert>
      ) : null}

      <ListToolbar>
        <form
          role="search"
          className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]"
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
            aria-label={t('filter-list')}
            className={selectClass}
            value={query.list ?? ''}
            onChange={(e) => {
              setSearch('');
              go({ list: e.target.value, q: undefined, status: undefined, sort: undefined });
            }}
          >
            {generic.map((list) => (
              <option key={list.key} value={list.key}>
                {listName(list)}
                {list.counts ? ` (${list.counts.values})` : ''}
              </option>
            ))}
          </select>
          <select
            aria-label={t('filter-status')}
            className={selectClass}
            value={query.status ?? ''}
            onChange={(e) => go({ status: (e.target.value || undefined) as Status | undefined })}
          >
            <option value="">{t('all-statuses')}</option>
            <option value="active">{t('status-active')}</option>
            <option value="to-review">{t('status-to-review')}</option>
            <option value="deactivated">{t('status-deactivated')}</option>
          </select>
          {/* U-9: the table's headings sort it; the phone's cards have none. */}
          <SortSelect className="md:hidden" sort={values?.sort ?? 'name'} columns={sortColumns} onChange={(sort) => go({ sort })} />
        </form>
      </ListToolbar>

      <Panel>
        {items.length === 0 ? (
          <ListEmpty
            icon={filtered ? SearchX : ListTree}
            title={filtered ? t('none-found') : t('no-values')}
            action={
              filtered ? (
                <Button variant="outline" size="small" onClick={resetFilters}>
                  {tCommon('reset-filters')}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        <table className={cn('hidden w-full text-sm', items.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <SortHeading name="name" sort={values?.sort ?? 'name'} href={(sort) => urlOf({ sort })}>
                {t('col-name')}
              </SortHeading>
              {mode === 'central' ? <th className="px-3 py-2 text-start font-medium">{t('col-synonyms')}</th> : null}
              <SortHeading name="origin" sort={values?.sort ?? 'name'} href={(sort) => urlOf({ sort })}>
                {t('col-origin')}
              </SortHeading>
              {mode === 'local' ? <th className="px-3 py-2 text-start font-medium">{t('mapping')}</th> : null}
              <SortHeading name="status" sort={values?.sort ?? 'name'} href={(sort) => urlOf({ sort })}>
                {tCommon('status')}
              </SortHeading>
              <th className="px-3 py-2 text-start font-medium">{t('used')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {items.map((value) => (
              <ClickableRow key={value.id} onOpen={() => setOpened(value)}>
                <td className="px-3 py-3">
                  <button type="button" className="text-start font-medium text-fg-brand hover:underline" onClick={() => setOpened(value)}>
                    {value.label}
                  </button>
                  {value.labelEn ? <span className="block text-xs text-fg-muted">{value.labelEn}</span> : null}
                </td>
                {mode === 'central' ? <td className="px-3 py-3 text-fg-muted">{synonymsOf(value)}</td> : null}
                <td className="px-3 py-3 text-fg-muted">{originOf(value)}</td>
                {mode === 'local' ? <td className="px-3 py-3 text-fg-muted">{value.centralMapping?.label ?? '—'}</td> : null}
                <td className="px-3 py-3">
                  <Badge tone={status(value).tone}>{status(value).label}</Badge>
                </td>
                <td className="px-3 py-3 text-fg-muted">{usedOf(value)}</td>
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {items.map((value) => (
            <li key={value.id}>
              <button
                type="button"
                onClick={() => setOpened(value)}
                className="flex w-full flex-col gap-1.5 rounded-md border border-border px-4 py-3 text-start hover:border-border-control"
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="font-medium">{value.label}</span>
                  <Badge tone={status(value).tone}>{status(value).label}</Badge>
                </span>
                <span className="text-xs text-fg-muted">
                  {[originOf(value), mode === 'local' && value.centralMapping ? value.centralMapping.label : null, usedOf(value)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {mode === 'central' && synonymsOf(value) !== '—' ? (
                  <span className="text-xs text-fg-muted">{synonymsOf(value)}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
        {values ? (
          <Pagination
            page={values.pagination.page}
            limit={values.pagination.limit}
            total={values.pagination.total}
            hrefFor={(page, limit) => urlOf({ page, limit })}
          />
        ) : null}
      </Panel>

      {elsewhere.map((list) => (
        <p key={list.key} className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          {t('own-screen', { list: listName(list) })}
          <Link href={list.screen ?? '#'} className="inline-flex items-center gap-1 font-medium text-fg-brand hover:underline">
            {t('open-own-screen')}
            <ArrowRight aria-hidden className="size-4 rtl:rotate-180" />
          </Link>
        </p>
      ))}

      {adding && current ? (
        <AddValue
          mode={mode}
          listKey={current.key}
          listLabel={listName(current)}
          hotel={hotel}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            router.refresh();
          }}
        />
      ) : null}
      {opened ? (
        <ValueSheet
          // A fresh sheet per value and per saved state (U-8).
          key={`${opened.id}:${opened.version}`}
          mode={mode}
          value={opened}
          onClose={() => setOpened(null)}
          onDone={() => {
            setOpened(null);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function AddValue({
  mode,
  listKey,
  listLabel,
  hotel,
  onClose,
  onDone,
}: {
  mode: Mode;
  listKey: string;
  listLabel: string;
  hotel: Hotel | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('masterdata');
  const tCommon = useTranslations('common');
  const say: Say = (key, values) => t(key as never, values as never);
  // One id for the whole sheet: a second press creates the same value, not a second one.
  const [id] = useState(() => newId());
  const [form, setForm] = useState({ label: '', labelEn: '', synonyms: '', centralMappingId: '', mappingName: '' });
  const tPick = useTranslations('pickers');
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!form.label.trim()) fields.label = t('required');
    if (mode === 'local' && !form.centralMappingId) fields.centralMappingId = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    try {
      await api(`/master-values/${id}`, {
        method: 'PUT',
        body: {
          listKey,
          label: form.label.trim(),
          labelEn: form.labelEn.trim() || null,
          ...(mode === 'central' ? { synonyms: lines(form.synonyms) } : { unitId: hotel?.id, centralMappingId: form.centralMappingId }),
        },
      });
      onDone();
    } catch (error) {
      setErrors(masterdataErrors(error, say));
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={mode === 'central' ? t('add-value') : t('add-local-value')}
      subtitle={mode === 'central' ? t('add-central-subtitle') : t('checked-against-the-central-values')}
      closeLabel={tCommon('close')}
      onSubmit={save}
      footer={<SheetFooter onClose={onClose} busy={busy} label={t('add')} />}
    >
      {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
      <Field label={t('field-list')} htmlFor="value-list">
        <Input id="value-list" value={listLabel} disabled readOnly />
      </Field>
      <Field label={`${t('field-name')} *`} htmlFor="value-label" error={errors.fields.label}>
        <Input
          id="value-label"
          value={form.label}
          maxLength={80}
          invalid={Boolean(errors.fields.label)}
          onChange={(e) => setForm({ ...form, label: e.target.value })}
        />
      </Field>
      <Field label={t('field-name-en')} htmlFor="value-label-en" error={errors.fields.labelEn}>
        <Input id="value-label-en" value={form.labelEn} maxLength={80} onChange={(e) => setForm({ ...form, labelEn: e.target.value })} />
      </Field>
      {mode === 'central' ? (
        <Field label={t('field-synonyms')} htmlFor="value-synonyms" error={errors.fields.synonyms} hint={t('synonyms-hint')}>
          <textarea
            id="value-synonyms"
            rows={3}
            className={textareaClass}
            value={form.synonyms}
            onChange={(e) => setForm({ ...form, synonyms: e.target.value })}
          />
        </Field>
      ) : (
        <Field label={`${t('field-mapping')} *`} htmlFor="value-mapping" error={errors.fields.centralMappingId} hint={t('mapping-hint')}>
          <PickerField
            id="value-mapping"
            value={form.centralMappingId ? { id: form.centralMappingId, label: form.mappingName } : null}
            invalid={Boolean(errors.fields.centralMappingId)}
            title={tPick('choose-value')}
            searchLabel={tPick('search-value')}
            placeholder={t('choose')}
            load={centralLoader(listKey)}
            onChange={(item) => setForm({ ...form, centralMappingId: item?.id ?? '', mappingName: item?.label ?? '' })}
          />
        </Field>
      )}
    </Sheet>
  );
}

type Outcome = 'MERGE' | 'KEEP_LOCAL' | 'ADOPT_CENTRAL';

export function ValueSheet({
  mode,
  value,
  onClose,
  onDone,
}: {
  mode: Mode;
  value: MasterValueRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('masterdata');
  const tCommon = useTranslations('common');
  const say: Say = (key, values) => t(key as never, values as never);
  const [form, setForm] = useState({
    label: value.label,
    labelEn: value.labelEn ?? '',
    synonyms: value.synonyms.join('\n'),
    centralMappingId: value.centralMapping?.id ?? '',
    mappingName: value.centralMapping?.label ?? '',
  });
  const tPick = useTranslations('pickers');
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [deactivating, setDeactivating] = useState(false);
  const [replacement, setReplacement] = useState<{ id: string; label: string } | null>(null);
  const [review, setReviewState] = useState<{ outcome: Outcome | ''; mergeIntoId: string; mergeIntoName: string; note: string }>({
    outcome: '',
    mergeIntoId: value.centralMapping?.id ?? '',
    mergeIntoName: value.centralMapping?.label ?? '',
    note: '',
  });
  /** A changed answer takes its "required" away: the message is about what was missing when "Decide" was pressed. */
  const setReview = (next: typeof review) => {
    setReviewState(next);
    setErrors((before) => {
      const fields = { ...before.fields };
      if (next.outcome) delete fields.outcome;
      if (next.mergeIntoId) delete fields.mergeIntoId;
      if (next.note.trim()) delete fields.note;
      return { ...before, fields };
    });
  };
  const [detail, setDetail] = useState<MasterValueDetail | null>(null);
  const local = value.origin === 'LOCAL';
  const editable = value.may.edit && value.active;
  useEffect(() => {
    let stale = false;
    api<MasterValueDetail>(`/master-values/${value.id}`)
      .then((loaded) => {
        if (!stale) setDetail(loaded);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [value.id]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setErrors(noErrors);
    try {
      await action();
      onDone();
    } catch (error) {
      setErrors(masterdataErrors(error, say));
      setDeactivating(false);
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    // The review has its own button; "Save" is for the value's own fields.
    if (!editable) return;
    if (!form.label.trim()) return setErrors({ fields: { label: t('required') } });
    void run(() =>
      api(`/master-values/${value.id}`, {
        method: 'PATCH',
        body: {
          version: value.version,
          label: form.label.trim(),
          labelEn: form.labelEn.trim() || null,
          ...(local ? (form.centralMappingId ? { centralMappingId: form.centralMappingId } : {}) : { synonyms: lines(form.synonyms) }),
        },
      }),
    );
  }

  function decide() {
    const fields: Record<string, string> = {};
    if (!review.outcome) fields.outcome = t('required');
    if (review.outcome === 'MERGE' && !review.mergeIntoId) fields.mergeIntoId = t('required');
    if (!review.note.trim()) fields.note = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    void run(() =>
      api(`/master-values/${value.id}/review`, {
        body: {
          version: value.version,
          outcome: review.outcome,
          ...(review.outcome === 'MERGE' ? { mergeIntoId: review.mergeIntoId } : {}),
          note: review.note.trim(),
        },
      }),
    );
  }

  const activeLocals = value.mappedLocals.filter((mapped) => mapped.active);
  const reviewed =
    value.reviewStatus === 'MERGED'
      ? t('reviewed-merged')
      : value.reviewStatus === 'KEPT_LOCAL'
        ? t('reviewed-kept')
        : value.reviewStatus === 'ADOPTED'
          ? t('reviewed-adopted')
          : null;

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={value.label}
        subtitle={local ? t('value-local', { hotel: value.unit?.shortName ?? '' }) : t('value-central')}
        closeLabel={tCommon('close')}
        onSubmit={save}
        footer={
          editable ? (
            <SheetFooter onClose={onClose} busy={busy} label={t('save')} />
          ) : (
            <Button variant="outline" onClick={onClose}>
              {tCommon('close')}
            </Button>
          )
        }
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {!value.active ? (
          <Alert
            tone="neutral"
            title={t('deactivated-on', { date: value.deactivatedAt ? formatDate(new Date(value.deactivatedAt)) : '—' })}
          >
            {value.replacedBy ? t('replaced-by', { name: value.replacedBy.label }) : null}
          </Alert>
        ) : null}
        {mode === 'local' && !local ? <p className="text-sm text-fg-muted">{t('central-values-are-maintained-by')}</p> : null}
        {reviewed ? (
          <p className="text-sm text-fg-muted">
            <span className="font-medium text-fg">{reviewed}.</span>{' '}
            {value.reviewNote ? t('review-note', { note: value.reviewNote }) : null}
          </p>
        ) : null}

        <Field label={editable ? `${t('field-name')} *` : t('field-name')} htmlFor="edit-label" error={errors.fields.label}>
          <Input
            id="edit-label"
            value={form.label}
            maxLength={80}
            disabled={!editable}
            invalid={Boolean(errors.fields.label)}
            onChange={(e) => setForm({ ...form, label: e.target.value })}
          />
        </Field>
        <Field label={t('field-name-en')} htmlFor="edit-label-en" error={errors.fields.labelEn}>
          <Input
            id="edit-label-en"
            value={form.labelEn}
            maxLength={80}
            disabled={!editable}
            onChange={(e) => setForm({ ...form, labelEn: e.target.value })}
          />
        </Field>
        {local ? (
          <Field label={t('field-mapping')} htmlFor="edit-mapping" error={errors.fields.centralMappingId} hint={t('mapping-hint')}>
            <PickerField
              id="edit-mapping"
              value={form.centralMappingId ? { id: form.centralMappingId, label: form.mappingName } : null}
              invalid={Boolean(errors.fields.centralMappingId)}
              disabled={!editable}
              title={tPick('choose-value')}
              searchLabel={tPick('search-value')}
              load={centralLoader(value.listKey)}
              onChange={(item) => (item ? setForm({ ...form, centralMappingId: item.id, mappingName: item.label }) : undefined)}
            />
          </Field>
        ) : (
          <Field
            label={t('field-synonyms')}
            htmlFor="edit-synonyms"
            error={errors.fields.synonyms}
            hint={editable ? t('synonyms-hint') : undefined}
          >
            <textarea
              id="edit-synonyms"
              rows={3}
              className={textareaClass}
              value={form.synonyms}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, synonyms: e.target.value })}
            />
          </Field>
        )}

        {value.listKey === 'document-type' ? <DocumentTypeRules valueId={value.id} editable={editable} /> : null}
        {value.listKey === 'working-time-model' ? <WorkingTimeValues valueId={value.id} editable={editable} /> : null}
        <div className="flex flex-col gap-1 text-sm">
          <p className="font-medium">{t('used-in')}</p>
          {detail && detail.usedIn.length > 0 ? (
            <ul className="text-fg-muted">
              {detail.usedIn.map((use) => (
                <li key={use.noun}>{t(`noun-${use.noun}` as never, { count: use.count } as never)}</li>
              ))}
            </ul>
          ) : (
            <p className="text-fg-muted">{value.used > 0 ? t('used-count', { count: value.used }) : t('used-nowhere')}</p>
          )}
        </div>
        {!local && value.mappedLocals.length > 0 ? (
          <div className="flex flex-col gap-1 text-sm">
            <p className="font-medium">{t('mapped-locals')}</p>
            <ul className="text-fg-muted">
              {value.mappedLocals.map((mapped) => (
                <li key={mapped.id} className={cn(!mapped.active && 'line-through')}>
                  {t('local-synonym', { name: mapped.label, hotel: mapped.unitShortName })}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {value.may.review ? (
          <div className="flex flex-col gap-3 rounded-md border border-border p-4">
            <Choices legend={t('review')} error={errors.fields.outcome}>
              <p className="text-sm text-fg-muted">{t('review-intro')}</p>
              {(
                [
                  ['MERGE', t('review-merge'), t('review-merge-hint')],
                  ['KEEP_LOCAL', t('review-keep'), t('review-keep-hint')],
                  ['ADOPT_CENTRAL', t('review-adopt'), t('review-adopt-hint')],
                ] as const
              ).map(([outcome, label, hint]) => (
                <label key={outcome} className="flex items-start gap-2 text-sm">
                  <input
                    type="radio"
                    name="review-outcome"
                    className={cn(checkClass, 'mt-0.5')}
                    checked={review.outcome === outcome}
                    onChange={() => setReview({ ...review, outcome })}
                  />
                  <span>
                    {label}
                    <span className="block text-xs text-fg-muted">{hint}</span>
                  </span>
                </label>
              ))}
            </Choices>
            {review.outcome === 'MERGE' ? (
              <Field label={`${t('field-merge-into')} *`} htmlFor="review-merge-into" error={errors.fields.mergeIntoId}>
                <PickerField
                  id="review-merge-into"
                  value={review.mergeIntoId ? { id: review.mergeIntoId, label: review.mergeIntoName } : null}
                  invalid={Boolean(errors.fields.mergeIntoId)}
                  title={tPick('choose-value')}
                  searchLabel={tPick('search-value')}
                  placeholder={t('choose')}
                  load={centralLoader(value.listKey)}
                  onChange={(item) => setReview({ ...review, mergeIntoId: item?.id ?? '', mergeIntoName: item?.label ?? '' })}
                />
              </Field>
            ) : null}
            <Field label={`${t('field-review-note')} *`} htmlFor="review-note" error={errors.fields.note}>
              <textarea
                id="review-note"
                rows={2}
                maxLength={500}
                className={textareaClass}
                value={review.note}
                onChange={(e) => setReview({ ...review, note: e.target.value })}
              />
            </Field>
            <div>
              <Button variant="secondary" disabled={busy} onClick={decide}>
                {t('decide')}
              </Button>
            </div>
          </div>
        ) : null}

        {value.may.edit ? (
          <div>
            {value.active ? (
              <Button variant="outline" disabled={busy} onClick={() => setDeactivating(true)}>
                {t('deactivate')}
              </Button>
            ) : value.reviewStatus !== 'MERGED' ? (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void run(() => api(`/master-values/${value.id}/reactivate`, { body: { version: value.version } }))}
              >
                {t('reactivate')}
              </Button>
            ) : null}
            {errors.fields.replacedById && !deactivating ? (
              <p className="mt-2 text-sm text-status-danger-fg">{errors.fields.replacedById}</p>
            ) : null}
          </div>
        ) : null}

        {detail ? (
          <div>
            <HistoryButton type="MasterValue" id={detail.id} />
          </div>
        ) : null}
      </Sheet>

      <Dialog
        open={deactivating}
        onClose={() => setDeactivating(false)}
        title={t('deactivate-value')}
        closeLabel={tCommon('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setDeactivating(false)}>
              {tCommon('cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  api(`/master-values/${value.id}/deactivate`, { body: { version: value.version, replacedById: replacement?.id ?? null } }),
                )
              }
            >
              {t('deactivate')}
            </Button>
          </>
        }
      >
        <p className="text-sm font-medium">{value.label}</p>
        <p className="text-sm text-fg-muted">{t('deactivate-text')}</p>
        <p className="text-sm">
          <span className="font-medium">{t('used-in')}: </span>
          {detail && detail.usedIn.length > 0
            ? detail.usedIn.map((use) => t(`noun-${use.noun}` as never, { count: use.count } as never)).join(', ')
            : t('used-count', { count: value.used })}
        </p>
        {!local && activeLocals.length > 0 ? <Alert tone="warning" title={t('deactivate-mapped', { count: activeLocals.length })} /> : null}
        <Field
          label={!local && activeLocals.length > 0 ? `${t('field-replacement')} *` : t('field-replacement')}
          htmlFor="deactivate-replacement"
          error={errors.fields.replacedById}
        >
          {/* A central value is replaced by a central one; a hotel's value by a central one too. */}
          <PickerField
            id="deactivate-replacement"
            value={replacement}
            invalid={Boolean(errors.fields.replacedById)}
            clearable
            title={tPick('choose-value')}
            searchLabel={tPick('search-value')}
            placeholder={t('no-replacement')}
            load={centralLoader(value.listKey, value.id)}
            onChange={(item) => setReplacement(item ? { id: item.id, label: item.label } : null)}
          />
        </Field>
      </Dialog>
    </>
  );
}
