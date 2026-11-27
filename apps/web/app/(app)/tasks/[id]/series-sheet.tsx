'use client';
// The series of a recurring task (RC-1 to RC-5), opened from its occurrences: the rule, the next due day,
// who does it. Who manages tasks changes what comes next (the occurrences already made stay, RC-4) or
// ends the series.
import type { SeriesDetail } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { noErrors, SheetFooter } from '@/components/admin/form';
import { FieldRow } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TimeField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { PickerField } from '@/components/ui/picker';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { taskErrors } from '@/lib/task-errors';
import { assigneeLoader } from '../new/new-task';
import { RepeatFields, ruleOf, useRuleText, type Repeat } from '../repeat-fields';

interface Draft {
  title: string;
  assignee: { id: string; label: string };
  dueTime: string;
  repeat: Repeat;
}

const draftOf = (series: SeriesDetail): Draft => ({
  title: series.title,
  assignee: { id: series.assignee.userId, label: series.assignee.displayName },
  dueTime: series.dueTime ?? '',
  repeat: {
    on: true,
    every: series.rule.every,
    unit: series.rule.unit,
    weekdays: series.rule.weekdays,
    monthDay: series.rule.monthDay ?? 1,
    month: series.rule.month ?? 1,
    endsOn: series.endsOn ?? '',
  },
});

export function SeriesButton({ seriesId, unitId }: { seriesId: string; unitId: string }) {
  const t = useTranslations('tasks');
  const tPick = useTranslations('pickers');
  const locale = useLocale();
  const router = useRouter();
  const ruleText = useRuleText();
  const say: Say = (key, values) => t(key as never, values as never);
  const [series, setSeries] = useState<SeriesDetail | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ending, setEnding] = useState(false);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);

  async function show() {
    setOpen(true);
    setErrors(noErrors);
    setEnding(false);
    try {
      const found = await api<SeriesDetail>(`/task-series/${seriesId}`);
      setSeries(found);
      setDraft(draftOf(found));
    } catch (error) {
      setErrors(taskErrors(error, say));
    }
  }
  const close = () => {
    setOpen(false);
    setBusy(false);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!series || !draft) return;
    if (!draft.title.trim()) return setErrors({ fields: { title: t('required') } });
    setBusy(true);
    setErrors(noErrors);
    try {
      const saved = ending
        ? await api<SeriesDetail>(`/task-series/${seriesId}/end`, { method: 'POST', body: { version: series.version } })
        : await api<SeriesDetail>(`/task-series/${seriesId}`, {
            method: 'PATCH',
            body: {
              version: series.version,
              title: draft.title.trim(),
              assigneeUserId: draft.assignee.id,
              dueTime: draft.dueTime || null,
              rule: ruleOf(draft.repeat),
              endsOn: draft.repeat.endsOn || null,
            },
          });
      setSeries(saved);
      setDraft(draftOf(saved));
      setEnding(false);
      setBusy(false);
      router.refresh();
    } catch (error) {
      setErrors(taskErrors(error, say));
      setBusy(false);
    }
  }

  const may = series?.may.change ?? false;
  return (
    <>
      <Button variant="link" className="h-auto p-0" onClick={() => void show()}>
        {t('series')}
      </Button>
      <Sheet
        open={open}
        onClose={close}
        title={t('series')}
        subtitle={series ? series.title : undefined}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={
          may ? (
            <SheetFooter onClose={close} busy={busy} label={ending ? t('series-end') : t('series-save')} />
          ) : (
            <Button variant="outline" type="button" onClick={close}>
              {t('close')}
            </Button>
          )
        }
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {series && draft ? (
          <>
            <dl className="divide-y divide-border">
              <FieldRow label={t('series-rule')}>{ruleText(series.rule, locale)}</FieldRow>
              <FieldRow label={t('series-next')}>{series.nextDueOn ? formatDay(series.nextDueOn) : t('series-ended')}</FieldRow>
              <FieldRow label={t('series-made')}>{series.occurrences}</FieldRow>
              <FieldRow label={t('responsible')}>{series.assignee.displayName}</FieldRow>
            </dl>
            {may && ending ? (
              <Alert tone="warning" title={t('series-end-confirm')}>
                {t('series-end-hint')}
              </Alert>
            ) : null}
            {may && !ending ? (
              <>
                <Alert tone="neutral" title={t('series-change-note')} />
                <Field label={`${t('title')} *`} htmlFor="series-title" error={errors.fields.title}>
                  <Input
                    id="series-title"
                    value={draft.title}
                    maxLength={160}
                    invalid={Boolean(errors.fields.title)}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  />
                </Field>
                <Field label={t('responsible')} htmlFor="series-assignee" error={errors.fields.assigneeUserId}>
                  <PickerField
                    id="series-assignee"
                    value={draft.assignee}
                    invalid={Boolean(errors.fields.assigneeUserId)}
                    title={tPick('choose-responsible')}
                    searchLabel={tPick('search-name')}
                    load={assigneeLoader(unitId)}
                    onChange={(item) => (item ? setDraft({ ...draft, assignee: { id: item.id, label: item.label } }) : undefined)}
                  />
                </Field>
                <Field label={t('due-time')} htmlFor="series-due-time" error={errors.fields.dueTime} hint={t('due-time-hint')}>
                  <TimeField id="series-due-time" value={draft.dueTime} onChange={(dueTime) => setDraft({ ...draft, dueTime })} />
                </Field>
                <RepeatFields
                  value={draft.repeat}
                  onChange={(repeat) => setDraft({ ...draft, repeat })}
                  errors={errors.fields}
                  locale={locale}
                  fixed
                />
                <Button type="button" variant="ghost" className="self-start" onClick={() => setEnding(true)}>
                  {t('series-end')}
                </Button>
              </>
            ) : null}
          </>
        ) : null}
      </Sheet>
    </>
  );
}
