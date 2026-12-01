'use client';
// COM-19 Views & columns (slice 2f; SV-1 to SV-7). A "View" button in a list's filter row opens a drawer
// (a sheet on the phone): the saved views with "Default" and "Personal" marks, the columns in order with
// show and hide (lists of cards have none), the sort, "Save as new view" with a name, save, rename,
// delete, start view, "Reset to default", and for the Super Admin "Publish as default" for a role or a
// hotel. A view is applied as the list's address, so a person's rights decide what it shows (SV-5).
import type { SavedViewView, ViewListKey, ViewSettings, ViewsOfList } from '@elisapart/core';
import { ArrowDown, ArrowUp, SlidersHorizontal } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { selectClass } from '@/components/admin/form';
import { Sheet } from '@/components/admin/sheet';
import { Switch } from '@/components/admin/switch';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { newId } from '@/lib/ids';

type Columns = NonNullable<ViewSettings['columns']>;

export function ViewButton({
  listKey,
  unitId,
  current,
  currentViewId,
  columns,
  sorts,
  hrefFor,
}: {
  listKey: ViewListKey;
  unitId: string | null;
  /** What the list shows now (its address). */
  current: ViewSettings;
  currentViewId: string | null;
  /** The list's columns with their names, in the list's own order; none for a list of cards. */
  columns: { key: string; label: string }[];
  sorts: { name: string; label: string }[];
  /** The list's address for these settings and this view (`none`: the list's own). */
  hrefFor: (settings: ViewSettings, viewId: string | null) => string;
}) {
  const t = useTranslations('views');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ViewsOfList | null>(null);
  const [draft, setDraft] = useState<{ sort: string; columns: Columns }>({ sort: '', columns: [] });
  const [name, setName] = useState('');
  const [rename, setRename] = useState('');
  const [target, setTarget] = useState('');
  const [replace, setReplace] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ownColumns = (): Columns => columns.map((column) => ({ key: column.key, shown: true }));
  const shown = data?.views.find((view) => view.id === currentViewId) ?? null;

  async function show() {
    setOpen(true);
    setProblem(null);
    setName('');
    setReplace(false);
    setDraft({ sort: current.sort ?? '', columns: current.columns ?? ownColumns() });
    try {
      const params = new URLSearchParams({ list: listKey });
      if (unitId) params.set('unit', unitId);
      const loaded = await api<ViewsOfList>(`/saved-views?${params.toString()}`);
      setData(loaded);
      setRename(loaded.views.find((view) => view.id === currentViewId)?.name ?? '');
    } catch {
      setProblem(t('error'));
    }
  }

  /** What the drawer would save: the list's filters as they are, the drawer's sort and columns. */
  const settingsNow = (): ViewSettings => ({
    filters: current.filters,
    sort: draft.sort || null,
    limit: current.limit,
    columns: columns.length > 0 ? draft.columns : null,
  });

  const go = (settings: ViewSettings, viewId: string | null) => {
    setOpen(false);
    router.push(hrefFor(settings, viewId));
  };

  /** `publishing`: a duplicate means a default exists for that role or hotel; the next press replaces it (SV-3). */
  async function run<T>(action: () => Promise<T>, then: (result: T) => void, publishing = false) {
    setBusy(true);
    setProblem(null);
    try {
      then(await action());
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      if (code === 'DUPLICATE' && publishing) {
        setProblem(t('error-default-exists'));
        setReplace(true);
      } else if (code === 'DUPLICATE') setProblem(t('error-name-taken'));
      else if (code === 'VERSION_CONFLICT') setProblem(t('error-conflict'));
      // V-12: the person has their limit of views; the server names it.
      else if (code === 'VIEW_LIMIT' && error instanceof ApiError)
        setProblem(t('error-limit', { count: Number(error.details[0]?.code) || 0 }));
      else setProblem(t('error'));
    } finally {
      setBusy(false);
    }
  }

  function saveAsNew(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setProblem(t('name-required'));
    const id = newId();
    const settings = settingsNow();
    void run(
      () =>
        api<SavedViewView>(`/saved-views/${id}`, {
          method: 'PUT',
          body: { listKey, name: name.trim(), settings, basedOnId: shown && shown.kind !== 'PERSONAL' ? shown.id : null },
        }),
      (view) => go(settings, view.id),
    );
  }

  const patch = (view: SavedViewView, body: Record<string, unknown>, after: (saved: SavedViewView) => void) =>
    run(() => api<SavedViewView>(`/saved-views/${view.id}`, { method: 'PATCH', body: { version: view.version, ...body } }), after);

  function publish() {
    if (!name.trim()) return setProblem(t('name-required'));
    if (!target) return setProblem(t('target-required'));
    const [kind, targetId] = target.split(':');
    const id = newId();
    const settings = settingsNow();
    void run(
      () =>
        api<SavedViewView>(`/saved-views/${id}`, {
          method: 'PUT',
          body: {
            listKey,
            name: name.trim(),
            kind: kind === 'role' ? 'ROLE_DEFAULT' : 'HOTEL_DEFAULT',
            ...(kind === 'role' ? { roleId: targetId } : { unitId: targetId }),
            settings,
            replace,
          },
        }),
      (view) => go(settings, view.id),
      true,
    );
  }

  const move = (index: number, by: number) => {
    const next = [...draft.columns];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(index + by, 0, item);
    setDraft({ ...draft, columns: next });
  };
  const labelOf = (key: string) => columns.find((column) => column.key === key)?.label ?? key;
  const defaults = data?.views.filter((view) => view.kind !== 'PERSONAL') ?? [];
  const resetTo = defaults[0] ?? null;

  return (
    <>
      <Button type="button" variant="outline" onClick={() => void show()}>
        <SlidersHorizontal aria-hidden />
        {t('button')}
      </Button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={t('title')}
        subtitle={{ tasks: t('list-tasks'), employees: t('list-employees'), accounts: t('list-accounts') }[listKey]}
        closeLabel={tCommon('close')}
        onSubmit={(event) => {
          event.preventDefault();
          go(settingsNow(), currentViewId);
        }}
        footer={
          <div className="flex flex-wrap gap-2">
            <Button type="submit">{t('apply')}</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => go({ filters: {}, sort: null, limit: null, columns: null }, resetTo?.id ?? 'none')}
            >
              {t('reset')}
            </Button>
          </div>
        }
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        <Field label={t('saved-view')} htmlFor="view-select">
          <select
            id="view-select"
            className={selectClass}
            value={currentViewId ?? ''}
            onChange={(e) => {
              const view = data?.views.find((entry) => entry.id === e.target.value);
              if (view) go(view.settings, view.id);
              else go({ filters: {}, sort: null, limit: null, columns: null }, 'none');
            }}
          >
            <option value="">{t('list-own')}</option>
            {(data?.views ?? []).map((view) => (
              <option key={view.id} value={view.id}>
                {view.name} · {view.kind === 'PERSONAL' ? t('personal') : t('default-for', { target: view.target ?? '' })}
                {view.isStart ? ` · ${t('start')}` : ''}
              </option>
            ))}
          </select>
        </Field>
        {shown ? (
          <div className="flex flex-wrap gap-2">
            <Badge tone={shown.kind === 'PERSONAL' ? 'info' : 'neutral'}>{shown.kind === 'PERSONAL' ? t('personal') : t('default')}</Badge>
            {shown.isStart ? <Badge tone="success">{t('start')}</Badge> : null}
          </div>
        ) : null}
        {shown && shown.kind !== 'PERSONAL' ? (
          <Alert tone="neutral" title={t('published-title')}>
            {t('published-text', {
              name: shown.publishedBy ?? '',
              date: shown.publishedAt ? formatDate(new Date(shown.publishedAt)) : '',
              target: shown.target ?? '',
            })}
          </Alert>
        ) : null}

        {columns.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('columns')}</legend>
            {draft.columns.map((column, index) => (
              <div
                key={column.key}
                data-column={column.key}
                className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1">{labelOf(column.key)}</span>
                <Button type="button" variant="ghost" size="small" disabled={index === 0} onClick={() => move(index, -1)}>
                  <ArrowUp aria-hidden />
                  <span className="sr-only">{t('up', { column: labelOf(column.key) })}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="small"
                  disabled={index === draft.columns.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown aria-hidden />
                  <span className="sr-only">{t('down', { column: labelOf(column.key) })}</span>
                </Button>
                <Switch
                  checked={column.shown}
                  label={t('show', { column: labelOf(column.key) })}
                  onChange={(next) =>
                    setDraft({ ...draft, columns: draft.columns.map((entry, at) => (at === index ? { ...entry, shown: next } : entry)) })
                  }
                />
              </div>
            ))}
          </fieldset>
        ) : null}
        <Field label={t('sort')} htmlFor="view-sort">
          <select id="view-sort" className={selectClass} value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: e.target.value })}>
            <option value="">{t('sort-own')}</option>
            {sorts.flatMap((sort) => [
              <option key={sort.name} value={sort.name}>
                {t('ascending', { column: sort.label })}
              </option>,
              <option key={`-${sort.name}`} value={`-${sort.name}`}>
                {t('descending', { column: sort.label })}
              </option>,
            ])}
          </select>
        </Field>

        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
          <Field label={t('name')} htmlFor="view-name" hint={shown && shown.kind !== 'PERSONAL' ? t('copy-hint') : undefined}>
            <Input id="view-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={saveAsNew}>
              {t('save-new')}
            </Button>
            {data?.publish ? (
              <>
                <select
                  aria-label={t('publish-for')}
                  className={selectClass}
                  value={target}
                  onChange={(e) => (setTarget(e.target.value), setReplace(false))}
                >
                  <option value="">{t('publish-for')}</option>
                  {data.publish.roles.map((role) => (
                    <option key={role.id} value={`role:${role.id}`}>
                      {t('publish-role', { name: role.name })}
                    </option>
                  ))}
                  {data.publish.units.map((unit) => (
                    <option key={unit.id} value={`unit:${unit.id}`}>
                      {t('publish-hotel', { name: unit.shortName })}
                    </option>
                  ))}
                </select>
                <Button type="button" variant="outline" disabled={busy} onClick={publish}>
                  {replace ? t('publish-replace') : t('publish')}
                </Button>
              </>
            ) : null}
          </div>
          {data?.publish ? <p className="text-xs text-fg-muted">{t('publish-note')}</p> : null}
        </div>

        {shown?.may.change ? (
          <div className="flex flex-col gap-2 rounded-md border border-border p-3">
            <Field label={t('rename')} htmlFor="view-rename">
              <Input id="view-rename" value={rename} maxLength={60} onChange={(e) => setRename(e.target.value)} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void patch(shown, { name: rename.trim(), settings: settingsNow() }, (saved) => go(saved.settings, saved.id))}
              >
                {t('save-changes')}
              </Button>
              {shown.kind === 'PERSONAL' ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void patch(shown, { isStart: !shown.isStart }, (saved) => go(saved.settings, saved.id))}
                >
                  {shown.isStart ? t('start-off') : t('start-on')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => api(`/saved-views/${shown.id}`, { method: 'DELETE', body: { version: shown.version } }),
                    () => go({ filters: {}, sort: null, limit: null, columns: null }, 'none'),
                  )
                }
              >
                {t('delete')}
              </Button>
            </div>
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
