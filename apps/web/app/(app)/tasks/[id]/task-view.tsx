'use client';
// COM-10 Task detail. States: open, in progress, returned with comment, for review, completed,
// cancelled, reopened; actions by state and by who the person is for this task. Slice 2e: the source and
// template (TK-5), recurrence with the series (RC-4), proof required and "proof missing" (TK-2),
// compliance (TK-4), the checklist card (COM-12), who cancelled or reopened and why (row 16). Left:
// department tasks and "take over" (step 3), subtasks per hotel (D-12).
import type { RecordFiles, TaskDetail } from '@elisapart/core';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { noErrors, SheetFooter, textareaClass } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { DateField, TimeField } from '@/components/ui/date-field';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { CommentsButton } from '@/components/comments/comments-panel';
import { HistoryButton } from '@/components/history/history-panel';
import { FilesBlock } from '@/components/files/files-block';
import { PickerField } from '@/components/ui/picker';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { taskErrors } from '@/lib/task-errors';
import { assigneeLoader } from '../new/new-task';
import { TaskStatus, useDueLabel, useDueMoment, useSource } from '../task-bits';
import { SeriesButton } from './series-sheet';

type SheetKind = 'return' | 'reopen' | 'cancel' | 'edit';

export function TaskView({
  task,
  userId,
  files,
  openFile = null,
}: {
  task: TaskDetail;
  userId: string;
  files: RecordFiles;
  /** A file to open at a page (from a search hit). */
  openFile?: { fileId: string; page: number | null } | null;
}) {
  const t = useTranslations('tasks');
  const tCommon = useTranslations('common');
  const tNav = useTranslations('nav');
  const router = useRouter();
  const searchParams = useSearchParams();
  const say: Say = (key, values) => t(key as never, values as never);
  const dueLabel = useDueLabel();
  const dueMoment = useDueMoment();
  const source = useSource();
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [edit, setEdit] = useState({
    title: task.title,
    description: task.description ?? '',
    dueOn: task.dueOn ?? '',
    dueTime: task.dueTime ?? '',
    assigneeUserId: task.assignee.userId,
    assigneeName: task.assignee.displayName,
  });
  const tPick = useTranslations('pickers');

  function open(kind: SheetKind) {
    setErrors(noErrors);
    setProblem(null);
    setText('');
    setEdit({
      title: task.title,
      description: task.description ?? '',
      dueOn: task.dueOn ?? '',
      dueTime: task.dueTime ?? '',
      assigneeUserId: task.assignee.userId,
      assigneeName: task.assignee.displayName,
    });
    setSheet(kind);
  }
  function close() {
    setSheet(null);
    setErrors(noErrors);
    setBusy(false);
  }

  async function send(path: string, body: Record<string, unknown>, method = 'POST', inSheet = false) {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/tasks/${task.id}${path}`, { method, body: { version: task.version, ...body } });
      close();
      router.refresh();
    } catch (error) {
      const mapped = taskErrors(error, say);
      // K-7: for the reviewer, missing proof means "send it back", not "add a file".
      const missing =
        path === '/review' && error instanceof ApiError && (error.code === 'PROOF_REQUIRED' || error.code === 'PHOTO_REQUIRED');
      if (inSheet) setErrors(mapped);
      else setProblem(missing ? t('error-proof-missing-review') : (mapped.form ?? t('error')));
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (sheet === 'edit') {
      const fields: Record<string, string> = {};
      if (!edit.title.trim()) fields.title = t('required');
      if (Object.keys(fields).length > 0) return setErrors({ fields });
      void send(
        '',
        {
          title: edit.title.trim(),
          description: edit.description.trim() || null,
          dueOn: edit.dueOn || null,
          // A time belongs to a day: without the day it is not sent.
          dueTime: edit.dueOn ? edit.dueTime || null : null,
          assigneeUserId: edit.assigneeUserId,
        },
        'PATCH',
        true,
      );
      return;
    }
    if (!text.trim()) return setErrors({ fields: { text: t('required') } });
    if (sheet === 'return') void send('/review', { decision: 'RETURN', comment: text.trim() }, 'POST', true);
    else if (sheet) void send(`/${sheet}`, { reason: text.trim() }, 'POST', true);
  }

  const sheetTexts: Record<SheetKind, [string, string | undefined, string, string]> = {
    return: [t('send-back'), t('send-back-subtitle', { name: task.assignee.displayName }), t('what-is-missing'), t('send-back')],
    reopen: [t('reopen'), t('reopen-subtitle'), t('reason'), t('reopen')],
    cancel: [t('cancel-task'), t('cancel-subtitle'), t('reason'), t('cancel-task')],
    edit: [t('edit-task'), undefined, '', tCommon('save')],
  };
  const [sheetTitle, sheetSubtitle, textLabel, sheetAction] = sheet ? sheetTexts[sheet] : ['', undefined, '', ''];
  const due = dueLabel(task);
  const waiting =
    task.status === 'FOR_REVIEW' && task.reviewer
      ? task.reviewer.userId === userId
        ? t('waiting-for-your-review')
        : t('waiting-for-review-by', { name: task.reviewer.displayName })
      : null;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader
        crumbs={[{ label: tNav('tasks'), href: '/tasks' }, { label: task.number }]}
        crumbsLabel={tNav('tasks')}
        title={task.title}
        subtitle={`${task.number} · ${task.unitName}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <TaskStatus task={task} />
            <CommentsButton
              type="Task"
              id={task.id}
              record={`${task.number} · ${task.title}`}
              count={task.comments}
              startOpen={searchParams.get('comments') === '1'}
            />
            <HistoryButton type="Task" id={task.id} />
          </div>
        }
      />
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {task.archivedAt ? <Alert tone="neutral" title={t('archived-on', { date: formatDateTime(new Date(task.archivedAt)) })} /> : null}
      {waiting ? <Alert tone={task.may.approve ? 'warning' : 'neutral'} title={waiting} /> : null}
      {task.returned ? (
        <Alert tone="warning" title={t('returned-from-review')}>
          {task.returnReason}
        </Alert>
      ) : null}
      {task.status === 'CANCELLED' && task.cancelReason ? (
        <Alert
          tone="neutral"
          title={
            task.cancelledBy
              ? t('cancelled-by-because', { name: task.cancelledBy, reason: task.cancelReason })
              : t('cancelled-because', { reason: task.cancelReason })
          }
        />
      ) : null}
      {task.reopened ? (
        <Alert tone="warning" title={t('reopened-by', { name: task.reopened.by, date: formatDateTime(new Date(task.reopened.at)) })}>
          {task.reopened.reason}
        </Alert>
      ) : null}
      {task.proofMissing && (task.status === 'OPEN' || task.status === 'IN_PROGRESS') ? (
        <Alert tone="warning" title={t('proof-missing')}>
          {t('proof-missing-hint')}
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {task.may.start ? (
          <Button variant="outline" disabled={busy} onClick={() => void send('/start', {})}>
            {t('start')}
          </Button>
        ) : null}
        {task.may.complete ? (
          <Button disabled={busy} onClick={() => void send('/complete', {})}>
            {task.reviewRequired ? t('submit-for-review') : t('done')}
          </Button>
        ) : null}
        {task.may.approve ? (
          <Button disabled={busy} onClick={() => void send('/review', { decision: 'APPROVE' })}>
            {t('approve')}
          </Button>
        ) : null}
        {task.may.sendBack ? (
          <Button variant="outline" disabled={busy} onClick={() => open('return')}>
            {t('send-back')}
          </Button>
        ) : null}
        {task.may.reopen ? (
          <Button variant="outline" disabled={busy} onClick={() => open('reopen')}>
            {t('reopen')}
          </Button>
        ) : null}
        {task.may.edit ? (
          <Button variant="outline" disabled={busy} onClick={() => open('edit')}>
            {t('edit')}
          </Button>
        ) : null}
        {task.may.cancel ? (
          <Button variant="ghost" disabled={busy} onClick={() => open('cancel')}>
            {t('cancel-task')}
          </Button>
        ) : null}
      </div>

      <Panel>
        {task.description ? <p className="whitespace-pre-line text-sm">{task.description}</p> : null}
        <dl className="divide-y divide-border">
          <FieldRow label={t('hotel')}>{task.unitName}</FieldRow>
          <FieldRow label={t('source')}>
            {source(task)}
            {task.template ? <span className="text-fg-muted"> · {t('template-version', { n: task.template.versionNo })}</span> : null}
          </FieldRow>
          {/* Offered to who can open the series (review 04, F-19). */}
          {task.seriesId && task.may.series ? (
            <FieldRow label={t('recurring')}>
              <span className="inline-flex flex-wrap items-center gap-2">
                {task.occurrenceOn ? t('occurrence-of', { date: dueMoment({ dueOn: task.occurrenceOn, dueTime: null }) ?? '' }) : null}
                <SeriesButton seriesId={task.seriesId} unitId={task.unitId} />
              </span>
            </FieldRow>
          ) : null}
          {task.proofRequired ? (
            <FieldRow label={t('proof')}>{task.proofMissing ? t('proof-required-missing') : t('proof-given')}</FieldRow>
          ) : null}
          {task.compliance ? <FieldRow label={t('compliance')}>{t('compliance-yes')}</FieldRow> : null}
          <FieldRow label={t('responsible')}>{task.assignee.displayName}</FieldRow>
          <FieldRow label={t('due')}>{due ?? dueMoment(task) ?? '—'}</FieldRow>
          <FieldRow label={t('review')}>{task.reviewer ? t('review-by', { name: task.reviewer.displayName }) : t('review-none')}</FieldRow>
          {task.doneBy && (task.status === 'FOR_REVIEW' || task.status === 'COMPLETED') ? (
            <FieldRow label={t(task.status === 'FOR_REVIEW' ? 'handed-in-by' : 'done-by')}>{task.doneBy.displayName}</FieldRow>
          ) : null}
          <FieldRow label={t('created-by')}>
            {t('created-by-on', { name: task.createdBy.displayName, date: formatDateTime(new Date(task.createdAt)) })}
          </FieldRow>
        </dl>
      </Panel>

      {task.checklist ? (
        <Panel
          title={t('checklist')}
          actions={
            <Link href={`/tasks/${task.id}/checklist`} className={buttonVariants({ variant: 'outline' })}>
              {t('checklist-open')}
            </Link>
          }
        >
          <p className="text-sm">
            {t('checklist-progress', { done: task.checklist.done + task.checklist.failed, total: task.checklist.total })}
            {task.checklist.failed > 0 ? (
              <span className="text-status-danger-fg"> · {t('checklist-failed', { n: task.checklist.failed })}</span>
            ) : null}
          </p>
          <div
            className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label={t('checklist')}
            aria-valuemin={0}
            aria-valuemax={task.checklist.total}
            aria-valuenow={task.checklist.done + task.checklist.failed}
          >
            <div
              className="h-full bg-secondary"
              style={{
                width: `${task.checklist.total ? Math.round(((task.checklist.done + task.checklist.failed) / task.checklist.total) * 100) : 0}%`,
              }}
            />
          </div>
        </Panel>
      ) : null}

      <FilesBlock
        target={{ recordType: 'Task', recordId: task.id }}
        subtitle={`${task.number} · ${task.title}`}
        initial={files}
        open={openFile}
      />

      <Sheet
        open={sheet !== null}
        onClose={close}
        title={sheetTitle}
        subtitle={sheetSubtitle}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={close} busy={busy} label={sheetAction} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {sheet === 'edit' ? (
          <>
            <Field label={`${t('title')} *`} htmlFor="edit-title" error={errors.fields.title}>
              <Input
                id="edit-title"
                value={edit.title}
                maxLength={160}
                invalid={Boolean(errors.fields.title)}
                onChange={(e) => setEdit({ ...edit, title: e.target.value })}
              />
            </Field>
            <Field label={t('description')} htmlFor="edit-description">
              <textarea
                id="edit-description"
                rows={4}
                className={textareaClass}
                value={edit.description}
                maxLength={2000}
                onChange={(e) => setEdit({ ...edit, description: e.target.value })}
              />
            </Field>
            <Field label={t('responsible')} htmlFor="edit-assignee" error={errors.fields.assigneeUserId}>
              <PickerField
                id="edit-assignee"
                value={{ id: edit.assigneeUserId, label: edit.assigneeName }}
                invalid={Boolean(errors.fields.assigneeUserId)}
                title={tPick('choose-responsible')}
                searchLabel={tPick('search-name')}
                load={assigneeLoader(task.unitId)}
                onChange={(item) => (item ? setEdit({ ...edit, assigneeUserId: item.id, assigneeName: item.label }) : undefined)}
              />
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={t('due-on')} htmlFor="edit-due" error={errors.fields.dueOn}>
                <DateField id="edit-due" value={edit.dueOn} onChange={(value) => setEdit({ ...edit, dueOn: value })} />
              </Field>
              <Field label={t('due-time')} htmlFor="edit-due-time" error={errors.fields.dueTime} hint={t('due-time-hint')}>
                <TimeField
                  id="edit-due-time"
                  value={edit.dueTime}
                  disabled={!edit.dueOn}
                  onChange={(value) => setEdit({ ...edit, dueTime: value })}
                />
              </Field>
            </div>
          </>
        ) : sheet ? (
          <Field label={`${textLabel} *`} htmlFor="task-text" error={errors.fields.text ?? errors.fields.comment ?? errors.fields.reason}>
            <textarea
              id="task-text"
              rows={4}
              className={textareaClass}
              value={text}
              maxLength={500}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
        ) : null}
      </Sheet>
    </div>
  );
}
