'use client';
// SA-11 (frames 315:26096 desktop, 315:26554 phone, edit sheet 342:43991). Cards: quiet period and
// bundling, reminder templates, mandatory notifications; "Edit" opens the sheet with "effective from".
// Module overrides and the other templates come with their modules (plan, differences 8 and 9).
import { RulesTabs } from '@/components/admin/rules-tabs';
import type { NotificationRulesView, RuleValues } from '@elisapart/core';
import { BellRing, CalendarClock, Lock, Moon, Pencil } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { SheetFooter, selectClass } from '@/components/admin/form';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField, TimeField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { formatDateTime, todayInBerlin, formatDay } from '@/lib/format';

const KEY_LABELS = {
  quietStart: 'key-quiet-start',
  quietEnd: 'key-quiet-end',
  bundleIntervalMinutes: 'key-bundle-interval',
  bundleAnchor: 'key-bundle-anchor',
  standardOffsetsDays: 'key-standard-offsets',
  taskAllDayAt: 'key-task-all-day-at',
  taskOverdueHours: 'key-task-overdue-hours',
} as const satisfies Record<keyof RuleValues, string>;

type Form = {
  quietStart: string;
  quietEnd: string;
  bundleIntervalMinutes: string;
  taskAllDayAt: string;
  taskOverdueHours: string;
  standardOffsetsDays: string;
  effectiveFrom: string;
  reason: string;
};

const formOf = (values: RuleValues): Form => ({
  quietStart: values.quietStart,
  quietEnd: values.quietEnd,
  bundleIntervalMinutes: String(values.bundleIntervalMinutes),
  taskAllDayAt: values.taskAllDayAt,
  taskOverdueHours: String(values.taskOverdueHours),
  standardOffsetsDays: values.standardOffsetsDays.join(', '),
  effectiveFrom: todayInBerlin(),
  reason: '',
});

export function NotificationRules({
  initial,
  viewing,
  retention = false,
  time = false,
}: {
  initial: NotificationRulesView;
  viewing: boolean;
  /** The person may also open the Retention tab (slice 2f). */
  retention?: boolean;
  /** The person may also open SA-20 (step 6, part 4). */
  time?: boolean;
}) {
  const t = useTranslations('rules');
  const tCommon = useTranslations('common');
  const tGroups = useTranslations('notifications');
  const [rules, setRules] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Form>(() => formOf(initial.values));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const v = rules.values;

  const every = (minutes: number) =>
    minutes % 60 === 0 ? t('every-hours', { count: minutes / 60 }) : t('every-minutes', { count: minutes });
  const quiet = v.quietStart === v.quietEnd ? t('no-quiet') : t('quiet-value', { start: v.quietStart, end: v.quietEnd });
  const set = (key: keyof Form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));

  const open = () => {
    setForm(formOf(rules.values));
    setErrors({});
    setProblem(null);
    setEditing(true);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const offsets = form.standardOffsetsDays
      .split(/[,;\s]+/)
      .filter(Boolean)
      .map((part) => Number(part));
    const hours = Number(form.taskOverdueHours);
    const local: Record<string, string> = {};
    if (offsets.length === 0 || offsets.some((day) => !Number.isInteger(day) || day < 0 || day > 365))
      local.standardOffsetsDays = t('offsets-invalid');
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) local.taskOverdueHours = t('hours-invalid');
    setErrors(local);
    if (Object.keys(local).length > 0) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = await api<NotificationRulesView>('/admin/notification-settings', {
        method: 'PUT',
        body: {
          values: {
            quietStart: form.quietStart,
            quietEnd: form.quietEnd,
            bundleIntervalMinutes: Number(form.bundleIntervalMinutes),
            taskAllDayAt: form.taskAllDayAt,
            taskOverdueHours: hours,
            standardOffsetsDays: [...new Set(offsets)].sort((a, b) => b - a),
          },
          effectiveFrom: form.effectiveFrom,
          reason: form.reason.trim() || null,
        },
      });
      setRules(next);
      setEditing(false);
      setNotice(form.effectiveFrom === todayInBerlin() ? t('saved') : t('saved-from', { day: formatDay(form.effectiveFrom) }));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.details.length > 0) {
        const fields: Record<string, string> = {};
        for (const detail of error.details) {
          const field =
            (detail.field ?? '')
              .replace(/^body\./, '')
              .replace(/^values\./, '')
              .split('.')[0] ?? '';
          fields[field] = field === 'effectiveFrom' ? t('from-invalid') : t('value-invalid');
        }
        setErrors(fields);
      } else setProblem(t('save-failed'));
    } finally {
      setBusy(false);
    }
  };

  const testPush = async () => {
    setNotice(null);
    setProblem(null);
    try {
      await api('/admin/notification-settings/test-push', { method: 'POST' });
      setNotice(t('test-sent'));
    } catch {
      setProblem(t('save-failed'));
    }
  };

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          viewing ? null : (
            <>
              <Button variant="outline" onClick={() => void testPush()}>
                <BellRing aria-hidden />
                {t('test-push')}
              </Button>
              <Button onClick={open}>
                <Pencil aria-hidden />
                {t('edit')}
              </Button>
            </>
          )
        }
      />
      <RulesTabs current="/settings/notifications" retention={retention} time={time} />
      {notice ? <Alert tone="success" title={notice} /> : null}
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {rules.upcoming.map((change) => (
        <div key={change.from} data-upcoming>
          <Alert tone="info" title={t('upcoming', { day: formatDay(change.from) })}>
            {t('upcoming-text')}
          </Alert>
        </div>
      ))}

      <Panel title={t('quiet-and-bundling')}>
        <dl className="grid gap-3 text-sm md:grid-cols-[14rem_1fr]">
          <dt className="flex items-center gap-2 text-fg-muted">
            <Moon aria-hidden className="size-4" />
            {t('quiet-period')}
          </dt>
          <dd data-rule="quiet">{quiet}</dd>
          <dt className="flex items-center gap-2 text-fg-muted">
            <BellRing aria-hidden className="size-4" />
            {t('bundling')}
          </dt>
          <dd data-rule="bundling">{t('bundling-value', { every: every(v.bundleIntervalMinutes), anchor: v.bundleAnchor })}</dd>
        </dl>
      </Panel>

      <Panel title={t('templates')}>
        <ul className="flex flex-col divide-y divide-border text-sm">
          <li className="flex flex-col gap-0.5 py-2 md:flex-row md:gap-4">
            <span className="font-medium md:w-56">{t('template-standard')}</span>
            <span data-rule="standard">{t('standard-value', { days: v.standardOffsetsDays.join(', ') })}</span>
          </li>
          <li className="flex flex-col gap-0.5 py-2 md:flex-row md:gap-4">
            <span className="font-medium md:w-56">{t('template-task')}</span>
            <span data-rule="task">{t('task-value', { at: v.taskAllDayAt, hours: v.taskOverdueHours })}</span>
          </li>
        </ul>
      </Panel>

      <Panel title={t('mandatory')}>
        <p className="text-sm text-fg-muted">{t('mandatory-text')}</p>
        <ul className="flex flex-col gap-1 text-sm">
          {rules.mandatory.map((group) => (
            <li key={group} className="flex items-center gap-2">
              <Lock aria-hidden className="size-4 text-fg-muted" />
              {tGroups(`group-${group}`)}
            </li>
          ))}
        </ul>
      </Panel>

      {rules.history.length > 0 ? (
        <Panel title={t('history')}>
          <ul className="flex flex-col divide-y divide-border text-sm">
            {rules.history.slice(0, 10).map((entry) => (
              <li key={`${entry.key}-${entry.at}`} className="flex flex-col gap-0.5 py-2">
                <span>
                  <span className="font-medium">{t(KEY_LABELS[entry.key])}</span>:{' '}
                  {Array.isArray(entry.value) ? entry.value.join(', ') : String(entry.value)}
                </span>
                <span className="flex items-center gap-1 text-xs text-fg-muted">
                  <CalendarClock aria-hidden className="size-3" />
                  {t('history-line', { from: formatDateTime(new Date(entry.from)), by: entry.by })}
                  {entry.reason ? ` · ${entry.reason}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Sheet
        open={editing}
        onClose={() => setEditing(false)}
        title={t('edit-title')}
        subtitle={t('edit-subtitle')}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void submit(event)}
        footer={<SheetFooter onClose={() => setEditing(false)} busy={busy} label={tCommon('save')} />}
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('quiet-from')} htmlFor="quiet-start" error={errors.quietStart}>
              <TimeField id="quiet-start" value={form.quietStart} onChange={set('quietStart')} invalid={Boolean(errors.quietStart)} />
            </Field>
            <Field label={t('quiet-to')} htmlFor="quiet-end" error={errors.quietEnd}>
              <TimeField id="quiet-end" value={form.quietEnd} onChange={set('quietEnd')} invalid={Boolean(errors.quietEnd)} />
            </Field>
          </div>
          <Field label={t('bundling')} htmlFor="bundle" error={errors.bundleIntervalMinutes}>
            <select
              id="bundle"
              className={selectClass}
              value={form.bundleIntervalMinutes}
              onChange={(e) => set('bundleIntervalMinutes')(e.target.value)}
            >
              {rules.bundleChoices.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {every(minutes)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('task-at')} htmlFor="task-at" error={errors.taskAllDayAt} hint={t('task-at-hint')}>
            <TimeField id="task-at" value={form.taskAllDayAt} onChange={set('taskAllDayAt')} invalid={Boolean(errors.taskAllDayAt)} />
          </Field>
          <Field label={t('task-hours')} htmlFor="task-hours" error={errors.taskOverdueHours}>
            <Input
              id="task-hours"
              inputMode="numeric"
              value={form.taskOverdueHours}
              onChange={(e) => set('taskOverdueHours')(e.target.value)}
              invalid={Boolean(errors.taskOverdueHours)}
            />
          </Field>
          <Field label={t('standard-days')} htmlFor="standard-days" error={errors.standardOffsetsDays} hint={t('standard-days-hint')}>
            <Input
              id="standard-days"
              value={form.standardOffsetsDays}
              onChange={(e) => set('standardOffsetsDays')(e.target.value)}
              invalid={Boolean(errors.standardOffsetsDays)}
            />
          </Field>
          <Field label={t('effective-from')} htmlFor="effective-from" error={errors.effectiveFrom}>
            <DateField
              id="effective-from"
              value={form.effectiveFrom}
              min={todayInBerlin()}
              onChange={set('effectiveFrom')}
              invalid={Boolean(errors.effectiveFrom)}
            />
          </Field>
          <Field label={t('reason')} htmlFor="reason" error={errors.reason}>
            <Input id="reason" value={form.reason} maxLength={500} onChange={(e) => set('reason')(e.target.value)} />
          </Field>
          <p className="text-xs text-fg-muted">{t('edit-note')}</p>
        </div>
      </Sheet>
    </div>
  );
}
