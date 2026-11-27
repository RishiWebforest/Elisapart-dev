'use client';
// COM-12 Checklist run. Items by kind (check, pass/fail, number against its target, text), each answer
// saved at once ("partly done" is simply the state between); a failed item needs a comment (CL-3), a
// photo-required item its photo first (CL-4); locked while with the reviewer or closed (CL-6); "Done" or
// "Submit for review" when every item is answered (TK-3). Left: "Create repair ticket" (step 15).
import type { ChecklistItemView, ChecklistView, RecordFiles } from '@elisapart/core';
import { Check, CircleAlert, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { textareaClass } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { FilesBlock } from '@/components/files/files-block';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { taskErrors } from '@/lib/task-errors';

interface Draft {
  valueNumber: string;
  valueText: string;
  comment: string;
  /** The comment field is open: the person is marking the item failed. */
  failing: boolean;
}

const draftOf = (item: ChecklistItemView): Draft => ({
  valueNumber: item.valueNumber === null ? '' : String(item.valueNumber),
  valueText: item.valueText ?? '',
  comment: item.comment ?? '',
  failing: false,
});

export function ChecklistRun({ initial, photos }: { initial: ChecklistView; photos: Record<string, RecordFiles> }) {
  const t = useTranslations('tasks');
  const tNav = useTranslations('nav');
  const router = useRouter();
  const say: Say = (key, values) => t(key as never, values as never);
  const [run, setRun] = useState(initial);
  const [drafts, setDrafts] = useState<Record<number, Draft>>(() =>
    Object.fromEntries(initial.items.map((item) => [item.position, draftOf(item)])),
  );
  const [problems, setProblems] = useState<Record<number, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | 'finish' | null>(null);
  const draft = (position: number) => drafts[position] ?? { valueNumber: '', valueText: '', comment: '', failing: false };
  const edit = (position: number, patch: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [position]: { ...draft(position), ...patch } }));

  async function answer(item: ChecklistItemView, result: 'OPEN' | 'DONE' | 'FAILED') {
    const own = draft(item.position);
    if (item.kind === 'NUMBER' && result !== 'OPEN' && own.valueNumber.trim() === '') {
      return setProblems((current) => ({ ...current, [item.position]: t('checklist-number-needed') }));
    }
    if (item.kind === 'TEXT' && result !== 'OPEN' && !own.valueText.trim()) {
      return setProblems((current) => ({ ...current, [item.position]: t('required') }));
    }
    if (result === 'FAILED' && !own.comment.trim()) {
      edit(item.position, { failing: true });
      return setProblems((current) => ({ ...current, [item.position]: t('checklist-comment-needed') }));
    }
    setBusy(item.position);
    setProblems((current) => ({ ...current, [item.position]: '' }));
    try {
      const next = await api<ChecklistView>(`/tasks/${run.taskId}/checklist/items/${item.position}`, {
        method: 'PATCH',
        body: {
          version: item.version,
          result,
          valueNumber: item.kind === 'NUMBER' && result !== 'OPEN' ? Number(own.valueNumber.replace(',', '.')) : null,
          valueText: item.kind === 'TEXT' && result !== 'OPEN' ? own.valueText.trim() : null,
          comment: result === 'OPEN' ? null : own.comment.trim() || null,
        },
      });
      setRun(next);
      const saved = next.items.find((entry) => entry.position === item.position);
      if (saved) edit(item.position, { ...draftOf(saved) });
    } catch (error) {
      const mapped = taskErrors(error, say);
      setProblems((current) => ({ ...current, [item.position]: mapped.form ?? Object.values(mapped.fields)[0] ?? t('error') }));
    } finally {
      setBusy(null);
    }
  }

  async function finish() {
    setBusy('finish');
    setProblem(null);
    try {
      await api(`/tasks/${run.taskId}/complete`, { method: 'POST', body: { version: run.taskVersion } });
      router.push(`/tasks/${run.taskId}`);
      router.refresh();
    } catch (error) {
      setProblem(taskErrors(error, say).form ?? t('error'));
      setBusy(null);
    }
  }

  const kindLabel: Record<ChecklistItemView['kind'], string> = {
    CHECK: t('item-kind-check'),
    PASS_FAIL: t('item-kind-pass-fail'),
    NUMBER: t('item-kind-number'),
    TEXT: t('item-kind-text'),
  };
  const answered = run.counts.done + run.counts.failed;
  const locked = !run.may.answer;
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader
        crumbs={[
          { label: tNav('tasks'), href: '/tasks' },
          { label: run.taskNumber, href: `/tasks/${run.taskId}` },
          { label: t('checklist') },
        ]}
        crumbsLabel={tNav('tasks')}
        title={run.title}
        subtitle={
          run.template
            ? `${run.taskNumber} · ${run.template.name} · ${t('template-version', { n: run.template.versionNo })}`
            : run.taskNumber
        }
      />
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {run.status === 'FOR_REVIEW' ? <Alert tone="neutral" title={t('checklist-locked-review')} /> : null}
      {run.status === 'COMPLETED' || run.status === 'CANCELLED' ? <Alert tone="neutral" title={t('checklist-locked-closed')} /> : null}

      <Panel>
        <p className="text-sm font-medium">
          {t('checklist-progress', { done: answered, total: run.counts.total })}
          {run.counts.failed > 0 ? (
            <span className="text-status-danger-fg"> · {t('checklist-failed', { n: run.counts.failed })}</span>
          ) : null}
        </p>
        <div
          className="h-2 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label={t('checklist')}
          aria-valuemin={0}
          aria-valuemax={run.counts.total}
          aria-valuenow={answered}
        >
          <div
            className="h-full bg-secondary"
            style={{ width: `${run.counts.total ? Math.round((answered / run.counts.total) * 100) : 0}%` }}
          />
        </div>
        {run.counts.open > 0 && answered > 0 && !locked ? <p className="text-xs text-fg-muted">{t('checklist-partly')}</p> : null}
      </Panel>

      <ol className="flex flex-col gap-3">
        {run.items.map((item) => {
          const own = draft(item.position);
          const working = busy === item.position;
          return (
            <li
              key={item.id}
              className={cn(
                'flex flex-col gap-3 rounded-lg border bg-surface p-4',
                item.result === 'FAILED' ? 'border-status-danger-fg' : 'border-border',
              )}
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden
                  className={cn(
                    'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs',
                    item.result === 'DONE'
                      ? 'bg-status-success-bg text-status-success-fg'
                      : item.result === 'FAILED'
                        ? 'bg-status-danger-bg text-status-danger-fg'
                        : 'bg-muted text-fg-muted',
                  )}
                >
                  {item.result === 'DONE' ? (
                    <Check className="size-3.5" />
                  ) : item.result === 'FAILED' ? (
                    <X className="size-3.5" />
                  ) : (
                    item.position
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{item.label}</p>
                  <p className="text-xs text-fg-muted">
                    {kindLabel[item.kind]}
                    {item.kind === 'NUMBER' && item.target !== null ? ` · ${t('item-target', { target: item.target })}` : null}
                    {item.photoRequired ? ` · ${t('item-photo-required')}` : null}
                  </p>
                  {item.result !== 'OPEN' ? (
                    <p className="mt-1 text-xs text-fg-muted">
                      {item.result === 'DONE'
                        ? t('item-done-by', { name: item.doneBy ?? '' })
                        : t('item-failed-by', { name: item.doneBy ?? '' })}
                      {item.kind === 'NUMBER' && item.valueNumber !== null ? ` · ${item.valueNumber}` : null}
                    </p>
                  ) : null}
                  {item.comment ? <p className="mt-1 whitespace-pre-line text-sm">{item.comment}</p> : null}
                  {item.kind === 'TEXT' && item.valueText && locked ? (
                    <p className="mt-1 whitespace-pre-line text-sm">{item.valueText}</p>
                  ) : null}
                </div>
              </div>

              {locked ? null : (
                <>
                  {item.kind === 'NUMBER' ? (
                    <Field label={t('item-value')} htmlFor={`item-${item.position}-value`}>
                      <Input
                        id={`item-${item.position}-value`}
                        inputMode="decimal"
                        value={own.valueNumber}
                        onChange={(e) => edit(item.position, { valueNumber: e.target.value })}
                      />
                    </Field>
                  ) : null}
                  {item.kind === 'TEXT' ? (
                    <Field label={t('item-text')} htmlFor={`item-${item.position}-text`}>
                      <textarea
                        id={`item-${item.position}-text`}
                        rows={2}
                        className={textareaClass}
                        maxLength={2000}
                        value={own.valueText}
                        onChange={(e) => edit(item.position, { valueText: e.target.value })}
                      />
                    </Field>
                  ) : null}
                  {own.failing || item.result === 'FAILED' ? (
                    <Field label={`${t('item-comment')} *`} htmlFor={`item-${item.position}-comment`}>
                      <textarea
                        id={`item-${item.position}-comment`}
                        rows={2}
                        className={textareaClass}
                        maxLength={2000}
                        value={own.comment}
                        onChange={(e) => edit(item.position, { comment: e.target.value })}
                      />
                    </Field>
                  ) : null}
                  {problems[item.position] ? (
                    <p className="flex items-center gap-1.5 text-sm text-status-danger-fg" role="alert">
                      <CircleAlert aria-hidden className="size-4" />
                      {problems[item.position]}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {item.kind === 'PASS_FAIL' ? (
                      <Button
                        variant={item.result === 'DONE' ? 'secondary' : 'outline'}
                        disabled={working}
                        onClick={() => void answer(item, 'DONE')}
                      >
                        {t('item-pass')}
                      </Button>
                    ) : (
                      <Button
                        variant={item.result === 'DONE' ? 'secondary' : 'outline'}
                        disabled={working}
                        onClick={() => void answer(item, 'DONE')}
                      >
                        {item.kind === 'CHECK' ? t('item-check') : t('item-save')}
                      </Button>
                    )}
                    {item.kind === 'PASS_FAIL' || item.kind === 'NUMBER' ? (
                      <Button
                        variant={item.result === 'FAILED' ? 'destructive' : 'outline'}
                        disabled={working}
                        onClick={() =>
                          own.failing || item.result === 'FAILED' ? void answer(item, 'FAILED') : edit(item.position, { failing: true })
                        }
                      >
                        {own.failing && item.result !== 'FAILED' ? t('item-save-failed') : t('item-fail')}
                      </Button>
                    ) : null}
                    {item.result !== 'OPEN' ? (
                      <Button variant="ghost" disabled={working} onClick={() => void answer(item, 'OPEN')}>
                        {t('item-undo')}
                      </Button>
                    ) : null}
                  </div>
                </>
              )}
              {item.photoRequired && photos[item.id] ? (
                <FilesBlock
                  title={t('item-photos')}
                  target={{ recordType: 'ChecklistItem', recordId: item.id, purpose: 'photo' }}
                  subtitle={`${run.taskNumber} · ${item.position}. ${item.label}`}
                  initial={photos[item.id] as RecordFiles}
                />
              ) : null}
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap gap-2">
        {run.may.finish ? (
          <Button disabled={busy !== null} onClick={() => void finish()}>
            {run.reviewRequired ? t('submit-for-review') : t('done')}
          </Button>
        ) : null}
        <Link href={`/tasks/${run.taskId}`} className={buttonVariants({ variant: 'ghost' })}>
          {t('checklist-back')}
        </Link>
      </div>
    </div>
  );
}
