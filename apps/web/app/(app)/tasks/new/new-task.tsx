'use client';
// COM-11 New task: title, description, responsible person, hotel, due date and time, review. Left for slice
// 2e: templates, recurrence, department tasks, proof file, linked record.
import type { Assignee } from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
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

export function NewTask({
  units,
  unitId,
  me,
}: {
  units: { id: string; shortName: string }[];
  unitId: string;
  me: { userId: string; displayName: string };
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
  });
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
    }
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
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    const id = newId();
    try {
      await api(`/tasks/${id}`, {
        method: 'PUT',
        body: {
          unitId: form.unitId,
          title: form.title.trim(),
          description: form.description.trim() || null,
          assigneeUserId,
          dueOn: form.dueOn,
          dueTime: form.dueTime || null,
          reviewRequired: form.reviewRequired,
          reviewerUserId: form.reviewRequired ? reviewerUserId : null,
        },
      });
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
      <Field label={`${t('title')} *`} htmlFor="task-title" error={errors.fields.title}>
        <Input
          id="task-title"
          value={form.title}
          maxLength={160}
          invalid={Boolean(errors.fields.title)}
          onChange={(e) => change({ title: e.target.value })}
        />
      </Field>
      <Field label={t('description')} htmlFor="task-description" error={errors.fields.description}>
        <textarea
          id="task-description"
          rows={4}
          className={textareaClass}
          value={form.description}
          maxLength={2000}
          onChange={(e) => change({ description: e.target.value })}
        />
      </Field>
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
        <Field label={`${t('due-on')} *`} htmlFor="task-due" error={errors.fields.dueOn}>
          <DateField
            id="task-due"
            value={form.dueOn}
            invalid={Boolean(errors.fields.dueOn)}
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
      <label className="flex items-center gap-3 text-sm">
        <Switch checked={form.reviewRequired} label={t('review-required')} onChange={(next) => change({ reviewRequired: next })} />
        {t('review-required')}
      </label>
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
          {t('create-task')}
        </Button>
        <Link href="/tasks" className={buttonVariants({ variant: 'ghost' })}>
          {tCommon('cancel')}
        </Link>
      </div>
    </form>
  );
}
