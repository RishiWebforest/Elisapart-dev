'use client';
// COM-11 New task: title, description, responsible person, hotel, due date and time, review. Slice 2e: from a
// template (TK-1; a locked template's fields read-only, row 15), proof required (TK-2), compliance (TK-4),
// repeating with its rule and first due date for who manages tasks (RC-1, RC-5). Left: department tasks
// (step 3), linked record (later modules).
import type { Assignee, SeriesDetail } from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { useLocale } from 'next-intl';
import { noErrors, selectClass, textareaClass } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { Switch } from '@/components/admin/switch';
import { DateField, TimeField } from '@/components/ui/date-field';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { PickerField, type PickLoader } from '@/components/ui/picker';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api, apiPage } from '@/lib/api';
import { todayInBerlin } from '@/lib/format';
import { newId } from '@/lib/ids';
import { taskErrors } from '@/lib/task-errors';
import { RepeatFields, defaultRepeat, ruleOf, type Repeat } from '../repeat-fields';

/**
 * Reads one part of the people a task of one hotel can be given to (picker COM-30, rule K-2). `without`
 * leaves one person out: the reviewer is never the responsible person.
 */
export function assigneeLoader(unitId: string, without?: string): PickLoader {
  return async (q, cursor) => {
    const params = new URLSearchParams({ unitId });
    if (q) params.set('q', q);
    if (cursor) params.set('cursor', cursor);
    const page = await apiPage<Assignee[]>(`/task-assignees?${params.toString()}`);
    return {
      items: page.data
        .filter((person) => person.userId !== without)
        .map((person) => ({ id: person.userId, label: person.displayName, sub: person.departmentName })),
      nextCursor: page.meta.nextCursor ?? null,
    };
  };
}

/** A template "New task" offers (`GET /task-templates`). */
interface OfferedTemplate {
  id: string;
  kind: 'TASK' | 'CHECKLIST';
  name: string;
  use: 'LOCKED' | 'ADJUSTABLE' | 'LOCAL';
  versionNo: number;
  content: {
    title: string;
    description: string | null;
    reviewRequired: boolean;
    proofRequired: boolean;
    compliance: boolean;
    items?: unknown[];
  };
}

export function NewTask({
  units,
  unitId,
  me,
  manageIn,
}: {
  units: { id: string; shortName: string }[];
  unitId: string;
  me: { userId: string; displayName: string };
  /** The hotels where the person manages tasks: only there a task can repeat (RC-5). */
  manageIn: string[];
}) {
  const t = useTranslations('tasks');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const say: Say = (key, values) => t(key as never, values as never);
  const [form, setForm] = useState({
    unitId,
    title: '',
    description: '',
    dueOn: todayInBerlin(),
    dueTime: '',
    reviewRequired: false,
    proofRequired: false,
    compliance: false,
  });
  const locale = useLocale();
  const [templates, setTemplates] = useState<OfferedTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const template = templates.find((entry) => entry.id === templateId) ?? null;
  // Row 15: what a locked template fills in is shown, not changed; title, person and due date stay the creator's.
  const locked = template?.use === 'LOCKED';
  const [repeat, setRepeat] = useState<Repeat>(() => defaultRepeat(todayInBerlin()));
  const mayRepeat = manageIn.includes(form.unitId);
  useEffect(() => {
    let current = true;
    api<OfferedTemplate[]>(`/task-templates?unitId=${form.unitId}`, { background: true })
      .then((found) => (current ? setTemplates(found) : undefined))
      .catch(() => (current ? setTemplates([]) : undefined));
    return () => {
      current = false;
    };
  }, [form.unitId]);
  // The people are picked, not typed: the form keeps who was chosen, with the name for the field.
  const [assignee, setAssignee] = useState<{ id: string; label: string } | null>(null);
  const [chosenReviewer, setChosenReviewer] = useState<{ id: string; label: string } | null>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const tPick = useTranslations('pickers');
  /** A change to a field takes its message away. */
  const clear = (...names: string[]) =>
    setErrors((current) => ({ fields: Object.fromEntries(Object.entries(current.fields).filter(([field]) => !names.includes(field))) }));
  const change = (patch: Partial<typeof form>) => {
    setForm({ ...form, ...patch });
    clear(...Object.keys(patch));
    // Another hotel has other people.
    if (patch.unitId && patch.unitId !== form.unitId) {
      setAssignee(null);
      setChosenReviewer(null);
      setTemplateId('');
    }
  };
  /** TK-1: a template fills in its fields; the title only when none was typed. */
  const pickTemplate = (id: string) => {
    setTemplateId(id);
    const chosen = templates.find((entry) => entry.id === id);
    if (!chosen) return;
    setForm((current) => ({
      ...current,
      title: current.title.trim() ? current.title : chosen.content.title,
      description: chosen.content.description ?? '',
      reviewRequired: chosen.content.reviewRequired,
      proofRequired: chosen.content.proofRequired,
      compliance: chosen.content.compliance,
    }));
  };
  const assigneeUserId = assignee?.id ?? '';
  // The reviewer: the person chosen; without a choice the creator, unless they do the task themselves.
  const reviewer =
    chosenReviewer && chosenReviewer.id !== assigneeUserId
      ? chosenReviewer
      : assigneeUserId !== me.userId
        ? { id: me.userId, label: t('reviewer-me', { name: me.displayName }) }
        : null;
  const reviewerUserId = reviewer?.id ?? '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!form.title.trim()) fields.title = t('required');
    if (!assigneeUserId) fields.assigneeUserId = t('required');
    if (!form.dueOn) fields.dueOn = t('required');
    if (form.reviewRequired && !reviewerUserId) fields.reviewerUserId = t('required');
    if (repeat.on && mayRepeat && repeat.unit === 'WEEK' && repeat.weekdays.length === 0) fields.weekdays = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    const id = newId();
    const common = {
      unitId: form.unitId,
      title: form.title.trim(),
      description: form.description.trim() || null,
      assigneeUserId,
      dueTime: form.dueTime || null,
      reviewRequired: form.reviewRequired,
      reviewerUserId: form.reviewRequired ? reviewerUserId : null,
      proofRequired: form.proofRequired,
      compliance: form.compliance,
      templateId: templateId || null,
    };
    try {
      if (repeat.on && mayRepeat) {
        // RC-2: the series and its first occurrence; the page opens that task.
        const series = await api<SeriesDetail>(`/task-series/${id}`, {
          method: 'PUT',
          body: { ...common, rule: ruleOf(repeat), startsOn: form.dueOn, endsOn: repeat.endsOn || null },
        });
        router.push(series.firstTaskId ? `/tasks/${series.firstTaskId}` : '/tasks');
        return;
      }
      await api(`/tasks/${id}`, { method: 'PUT', body: { ...common, dueOn: form.dueOn } });
      router.push(`/tasks/${id}`);
    } catch (error) {
      setErrors(taskErrors(error, say));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex max-w-2xl flex-col gap-5">
      <PageHeader title={t('new-task')} subtitle={t('new-subtitle')} />
      {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
      {units.length > 1 ? (
        <Field label={`${t('hotel')} *`} htmlFor="task-unit">
          <select id="task-unit" className={selectClass} value={form.unitId} onChange={(e) => change({ unitId: e.target.value })}>
            {units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.shortName}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {templates.length > 0 ? (
        <Field
          label={t('template')}
          htmlFor="task-template"
          error={errors.fields.templateId}
          hint={template?.kind === 'CHECKLIST' ? t('template-checklist-hint', { count: template.content.items?.length ?? 0 }) : undefined}
        >
          <select id="task-template" className={selectClass} value={templateId} onChange={(e) => pickTemplate(e.target.value)}>
            <option value="">{t('template-none')}</option>
            {templates.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.kind === 'CHECKLIST' ? t('template-option-checklist', { name: entry.name }) : entry.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {locked ? <Alert tone="neutral" title={t('template-locked-note')} /> : null}
      <Field label={`${t('title')} *`} htmlFor="task-title" error={errors.fields.title}>
        <Input
          id="task-title"
          value={form.title}
          maxLength={160}
          invalid={Boolean(errors.fields.title)}
          onChange={(e) => change({ title: e.target.value })}
        />
      </Field>
      <Field
        label={t('description')}
        htmlFor="task-description"
        error={errors.fields.description}
        hint={locked ? t('from-template-locked') : undefined}
      >
        <textarea
          id="task-description"
          rows={4}
          className={textareaClass}
          value={form.description}
          maxLength={2000}
          readOnly={locked}
          onChange={(e) => change({ description: e.target.value })}
        />
      </Field>
      <Field label={`${t('responsible')} *`} htmlFor="task-assignee" error={errors.fields.assigneeUserId}>
        <PickerField
          id="task-assignee"
          value={assignee}
          invalid={Boolean(errors.fields.assigneeUserId)}
          title={tPick('choose-responsible')}
          searchLabel={tPick('search-name')}
          load={assigneeLoader(form.unitId)}
          onChange={(item) => {
            setAssignee(item ? { id: item.id, label: item.label } : null);
            clear('assigneeUserId');
          }}
        />
      </Field>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Field
          label={`${repeat.on && mayRepeat ? t('first-due-on') : t('due-on')} *`}
          htmlFor="task-due"
          error={errors.fields.dueOn ?? errors.fields.startsOn}
        >
          <DateField
            id="task-due"
            value={form.dueOn}
            // RC-6: a recurring task starts today or later; a single task may carry a day that has passed.
            min={repeat.on && mayRepeat ? todayInBerlin() : undefined}
            invalid={Boolean(errors.fields.dueOn ?? errors.fields.startsOn)}
            onChange={(value) => change({ dueOn: value })}
          />
        </Field>
        <Field label={t('due-time')} htmlFor="task-due-time" error={errors.fields.dueTime} hint={t('due-time-hint')}>
          <TimeField
            id="task-due-time"
            value={form.dueTime}
            invalid={Boolean(errors.fields.dueTime)}
            onChange={(value) => change({ dueTime: value })}
          />
        </Field>
      </div>
      {mayRepeat ? <RepeatFields value={repeat} onChange={setRepeat} errors={errors.fields} locale={locale} /> : null}
      {(
        [
          ['reviewRequired', 'review-required'],
          ['proofRequired', 'proof-required'],
          ['compliance', 'compliance-task'],
        ] as const
      ).map(([name, label]) => (
        <label key={name} className="flex items-center gap-3 text-sm">
          <Switch checked={form[name]} label={t(label)} disabled={locked} onChange={(next) => change({ [name]: next })} />
          <span>
            {t(label)}
            {name === 'proofRequired' ? <span className="block text-xs text-fg-muted">{t('proof-required-hint')}</span> : null}
            {name === 'compliance' ? <span className="block text-xs text-fg-muted">{t('compliance-hint')}</span> : null}
          </span>
        </label>
      ))}
      {form.reviewRequired ? (
        <Field label={`${t('reviewer')} *`} htmlFor="task-reviewer" error={errors.fields.reviewerUserId}>
          <PickerField
            id="task-reviewer"
            value={reviewer}
            invalid={Boolean(errors.fields.reviewerUserId)}
            title={tPick('choose-reviewer')}
            searchLabel={tPick('search-name')}
            load={assigneeLoader(form.unitId, assigneeUserId || undefined)}
            onChange={(item) => {
              setChosenReviewer(item ? { id: item.id, label: item.label } : null);
              clear('reviewerUserId');
            }}
          />
        </Field>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {repeat.on && mayRepeat ? t('create-recurring') : t('create-task')}
        </Button>
        <Link href="/tasks" className={buttonVariants({ variant: 'ghost' })}>
          {tCommon('cancel')}
        </Link>
      </div>
    </form>
  );
}
