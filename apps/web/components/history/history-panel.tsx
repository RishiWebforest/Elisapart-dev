'use client';
// COM-16 History panel (frames 109:17099 desktop, 109:17556 phone, no changes yet 109:17826, system
// actor 109:18067, reason shown 109:18347, filtered by field 109:18627). A drawer from the side on
// desktop, full screen on the phone, opened by "History" in a record's header. Newest first everywhere
// (the base frame runs the other way, the filtered one this way), 30 at a time with "load more"
// (rule U-10), filter by one field (HI-1, HI-2); a protected value reads "changed" (HI-3).
import type { HistoryPage } from '@elisapart/core';
import { Cog, History, Plug } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { selectClass } from '@/components/admin/form';
import { More, useMore } from '@/components/admin/more';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { apiPage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { initials, useEntryText } from './entry-text';

type Loaded = Omit<HistoryPage, 'nextCursor'> & { nextCursor: string | null; field: string };

const path = (type: string, id: string, field: string, cursor?: string) => {
  const query = new URLSearchParams();
  if (field) query.set('field', field);
  if (cursor) query.set('cursor', cursor);
  const text = query.toString();
  return `/records/${type}/${id}/history${text ? `?${text}` : ''}`;
};

export function HistoryButton({
  type,
  id,
  label,
  variant = 'outline',
}: {
  type: string;
  id: string;
  label?: string;
  variant?: 'outline' | 'ghost';
}) {
  const tCommon = useTranslations('common');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)} aria-haspopup="dialog">
        <History aria-hidden />
        {label ?? tCommon('history')}
      </Button>
      {/* Into the page's root: opened from inside another sheet, it must not sit in that sheet's form. */}
      {open ? createPortal(<HistoryPanel type={type} id={id} onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

export function HistoryPanel({ type, id, onClose }: { type: string; id: string; onClose: () => void }) {
  const t = useTranslations('history');
  const tCommon = useTranslations('common');
  const text = useEntryText();
  const [field, setField] = useState('');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    apiPage<HistoryPage>(path(type, id, field)).then(
      (page) => {
        if (alive) setLoaded({ ...page.data, nextCursor: page.meta.nextCursor ?? null, field });
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [type, id, field]);

  const current = loaded && loaded.field === field ? loaded : null;
  const { rows, more } = useMore(current?.entries ?? [], current?.nextCursor ?? null, async (cursor) => {
    const page = await apiPage<HistoryPage>(path(type, id, field, cursor));
    return { data: page.data.entries, meta: page.meta };
  });

  const subtitle = current
    ? field
      ? t('filtered-count', { field: text.fieldLabel(field), count: current.total })
      : t('changes-count', { count: current.total })
    : undefined;

  return (
    <Sheet
      open
      onClose={onClose}
      title={tCommon('history')}
      subtitle={subtitle}
      closeLabel={tCommon('close')}
      onSubmit={onClose}
      footer={
        <Button variant="outline" onClick={onClose}>
          {tCommon('close')}
        </Button>
      }
    >
      {failed ? <Alert tone="danger" title={t('load-failed')} /> : null}
      {current && (current.fields.length > 0 || field) ? (
        <div className="flex items-center gap-2">
          <label htmlFor="history-field" className="sr-only">
            {t('field-filter')}
          </label>
          <select id="history-field" className={selectClass} value={field} onChange={(event) => setField(event.target.value)}>
            <option value="">{t('all-fields')}</option>
            {current.fields.map((name) => (
              <option key={name} value={name}>
                {text.fieldLabel(name)}
              </option>
            ))}
          </select>
          {field ? (
            <span className="shrink-0 rounded-full bg-status-info-bg px-2 py-0.5 text-xs font-medium text-status-info-fg">
              {t('filter-active')}
            </span>
          ) : null}
        </div>
      ) : null}
      {!current && !failed ? <p className="text-sm text-fg-muted">{tCommon('please-wait')}</p> : null}
      {current && rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-md border border-border p-6 text-center">
          <History aria-hidden className="size-6 text-fg-muted" />
          <p className="font-medium">{t('no-changes-yet')}</p>
          <p className="text-sm text-fg-muted">{t('no-changes-yet-text')}</p>
        </div>
      ) : null}
      {rows.length > 0 ? (
        <ol className="flex flex-col gap-3" aria-label={tCommon('history')}>
          {rows.map((entry) => (
            <li key={entry.id} className="flex gap-3 rounded-md bg-muted/50 p-3">
              <span
                aria-hidden
                className="grid size-8 shrink-0 place-items-center rounded-full bg-primary-subtle text-xs font-semibold text-fg-brand"
              >
                {entry.actor.kind === 'SYSTEM' ? (
                  <Cog className="size-4" />
                ) : entry.actor.kind === 'INTERFACE' ? (
                  <Plug className="size-4" />
                ) : (
                  initials(entry.actor.label)
                )}
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-xs text-fg-muted">
                  {[text.actorText(entry), formatDateTime(new Date(entry.at)), ...text.extras(entry)].join(' · ')}
                </p>
                <p className="text-sm font-medium">{text.headline(entry)}</p>
                {entry.changes.map((change) => (
                  <p key={change.field} className="text-sm break-words">
                    {text.changeText(change, entry.names, entry.entity)}
                  </p>
                ))}
                {entry.reason ? <p className="text-sm text-fg-muted">{t('reason', { reason: entry.reason })}</p> : null}
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      <More more={more} />
      {current && rows.length > 0 ? <p className="text-xs text-fg-muted">{t('note')}</p> : null}
    </Sheet>
  );
}
