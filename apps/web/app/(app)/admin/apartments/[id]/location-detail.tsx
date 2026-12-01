'use client';
// ADM-60 (build step 4; LC-5): the facts of an apartment or area, its internal notes (pinned first; an edit
// keeps the earlier text in the history; archived, never deleted) and its history.
import type { LocationDetail, LocationNoteView } from '@elisapart/core';
import { Pin } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { noErrors, SheetFooter, textareaClass } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { HistoryButton } from '@/components/history/history-panel';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import type { FormErrors } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { newId } from '@/lib/ids';

export function LocationDetailPage({ location }: { location: LocationDetail }) {
  const t = useTranslations('locations');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const locale = useLocale();
  const router = useRouter();
  const [sheet, setSheet] = useState<null | { note: LocationNoteView | null; id: string }>(null);
  const [body, setBody] = useState('');
  const [pinned, setPinned] = useState(false);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const title = location.kind === 'APARTMENT' ? t('apartment-title', { number: location.number ?? '' }) : location.name;

  function open(note: LocationNoteView | null) {
    setBody(note?.body ?? '');
    setPinned(note?.pinned ?? false);
    setErrors(noErrors);
    setSheet({ note, id: newId() });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!sheet) return;
    if (!body.trim()) return setErrors({ fields: { body: tUsers('required') } });
    setBusy(true);
    try {
      if (sheet.note)
        await api(`/admin/location-notes/${sheet.note.id}`, {
          method: 'PATCH',
          body: { version: sheet.note.version, body: body.trim(), pinned },
        });
      else await api(`/admin/locations/${location.id}/notes/${sheet.id}`, { method: 'PUT', body: { body: body.trim(), pinned } });
      setSheet(null);
      router.refresh();
    } catch {
      setErrors({ form: tUsers('error'), fields: {} });
    } finally {
      setBusy(false);
    }
  }

  async function archive(note: LocationNoteView) {
    setProblem(null);
    try {
      await api(`/admin/location-notes/${note.id}`, { method: 'PATCH', body: { version: note.version, archive: true } });
      router.refresh();
    } catch {
      setProblem(tUsers('error'));
    }
  }

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        crumbs={[
          { label: tNav('apartments'), href: location.kind === 'AREA' ? '/admin/apartments?tab=areas' : '/admin/apartments' },
          { label: title },
        ]}
        crumbsLabel={tNav('apartments')}
        title={title}
        subtitle={
          location.kind === 'APARTMENT'
            ? [location.floorLabel, location.apartmentCategory].filter(Boolean).join(' · ') || undefined
            : undefined
        }
        actions={<HistoryButton type="Location" id={location.id} />}
      />
      {problem ? <Alert tone="danger" title={problem} /> : null}
      <Panel title={t('facts')} actions={location.active ? null : <Badge tone="neutral">{t('inactive')}</Badge>}>
        <dl className="divide-y divide-border">
          {location.kind === 'APARTMENT' ? (
            <>
              <FieldRow label={t('number')}>{location.number}</FieldRow>
              {location.name !== location.number ? <FieldRow label={t('name')}>{location.name}</FieldRow> : null}
              <FieldRow label={t('category')}>{location.apartmentCategory ?? '—'}</FieldRow>
              <FieldRow label={t('status-label')}>{location.pmsStatus ?? t('status-later')}</FieldRow>
            </>
          ) : (
            <FieldRow label={t('area-type')}>
              {location.areaType ? (locale === 'en' && location.areaType.labelEn) || location.areaType.label : '—'}
            </FieldRow>
          )}
          <FieldRow label={t('floor')}>{location.floorLabel ?? '—'}</FieldRow>
          <FieldRow label={t('responsible')}>
            {[location.responsible?.name, location.responsibleDepartment?.name].filter(Boolean).join(' · ') || '—'}
          </FieldRow>
        </dl>
      </Panel>
      <Panel
        title={t('notes')}
        actions={
          location.may.notes ? (
            <Button variant="outline" size="small" onClick={() => open(null)}>
              {t('add-note')}
            </Button>
          ) : null
        }
      >
        {location.noteList.length === 0 ? <p className="text-sm text-fg-muted">{t('no-notes')}</p> : null}
        <ul className="flex flex-col gap-2" data-location-notes>
          {location.noteList.map((note) => (
            <li key={note.id} className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 whitespace-pre-line">
                  {note.pinned ? <Pin className="size-4 shrink-0 text-fg-brand" aria-label={t('pinned')} /> : null}
                  {note.body}
                </p>
                <p className="text-xs text-fg-muted">
                  {[note.author, formatDateTime(new Date(note.updatedAt))].filter(Boolean).join(' · ')}
                </p>
              </div>
              {location.may.notes ? (
                <>
                  <Button variant="ghost" size="small" onClick={() => open(note)}>
                    {tCommon('change')}
                  </Button>
                  <Button variant="ghost" size="small" onClick={() => void archive(note)}>
                    {t('archive-note')}
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={t('technical-history')}>
        <p className="text-sm text-fg-muted">{t('technical-later')}</p>
      </Panel>
      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={sheet?.note ? t('change-note') : t('add-note')}
        subtitle={t('note-subtitle')}
        closeLabel={tUsers('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={() => setSheet(null)} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('note')} *`} htmlFor="loc-note" error={errors.fields.body}>
          <textarea
            id="loc-note"
            rows={4}
            maxLength={2000}
            className={textareaClass}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          {t('pin')}
        </label>
      </Sheet>
    </div>
  );
}
