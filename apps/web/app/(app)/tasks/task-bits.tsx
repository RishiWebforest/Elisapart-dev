'use client';
// What the task screens share: the status label, the "due" label and the source of a task.
import type { TaskRow } from '@elisapart/core';
import { Clock, ListChecks, Repeat } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { cn } from '@/lib/cn';
import { formatDay, todayInBerlin } from '@/lib/format';

const TONE: Record<TaskRow['status'], BadgeTone> = {
  OPEN: 'neutral',
  IN_PROGRESS: 'info',
  FOR_REVIEW: 'warning',
  COMPLETED: 'success',
  CANCELLED: 'neutral',
};

export function TaskStatus({ task }: { task: Pick<TaskRow, 'status' | 'returned'> }) {
  const t = useTranslations('tasks');
  const tCommon = useTranslations('common');
  const label =
    task.status === 'OPEN'
      ? t('status-open')
      : task.status === 'IN_PROGRESS'
        ? task.returned
          ? t('in-progress-returned')
          : tCommon('in-progress')
        : task.status === 'FOR_REVIEW'
          ? t('for-review')
          : task.status === 'COMPLETED'
            ? t('completed')
            : t('cancelled');
  return <Badge tone={TONE[task.status]}>{label}</Badge>;
}

type Due = Pick<TaskRow, 'dueOn' | 'dueTime' | 'overdue' | 'status'>;

/** A task's due day, with its clock time where one is set: "25.11.2026" or "25.11.2026, 14:00". */
export function useDueMoment() {
  const t = useTranslations('tasks');
  return (task: Pick<TaskRow, 'dueOn' | 'dueTime'>): string | null => {
    if (!task.dueOn) return null;
    return task.dueTime ? t('day-at-time', { date: formatDay(task.dueOn), time: task.dueTime }) : formatDay(task.dueOn);
  };
}

/** "Fällig heute", "Fällig heute, 14:00", "Fällig 25.11.2026", "Überfällig seit …" or nothing for a closed task. */
export function useDueLabel() {
  const t = useTranslations('tasks');
  const moment = useDueMoment();
  return (task: Due): string | null => {
    if (task.status === 'COMPLETED' || task.status === 'CANCELLED') return null;
    if (!task.dueOn) return t('no-due');
    if (task.overdue) return t('overdue-since', { date: moment(task) ?? '' });
    if (task.dueOn !== todayInBerlin()) return t('due-day', { date: moment(task) ?? '' });
    return task.dueTime ? t('due-today-at', { time: task.dueTime }) : t('due-today');
  };
}

export function DuePill({ task }: { task: Due }) {
  const label = useDueLabel()(task);
  if (!label) return null;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium',
        task.overdue ? 'bg-status-danger-bg text-status-danger-fg' : 'bg-status-neutral-bg text-status-neutral-fg',
      )}
    >
      <Clock aria-hidden className="size-3.5" />
      {label}
    </span>
  );
}

/** TK-5 (row 19): where a task comes from: "Manual", "Recurring", "Checklist", "Compliance", and its template. */
export function useSource() {
  const t = useTranslations('tasks');
  return (task: Pick<TaskRow, 'kind' | 'template'>): string => {
    const kind = t(
      task.kind === 'RECURRING'
        ? 'source-recurring'
        : task.kind === 'CHECKLIST'
          ? 'source-checklist'
          : task.kind === 'COMPLIANCE'
            ? 'source-compliance'
            : 'source-manual',
    );
    return task.template ? `${kind} · ${task.template.name}` : kind;
  };
}

/** The marks on a row: recurring, and a checklist's progress ("4 of 9"). */
export function TaskMarks({ task }: { task: Pick<TaskRow, 'seriesId' | 'checklist'> }) {
  const t = useTranslations('tasks');
  return (
    <>
      {task.seriesId ? (
        <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
          <Repeat aria-hidden className="size-3.5" />
          {t('recurring')}
        </span>
      ) : null}
      {task.checklist ? (
        <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
          <ListChecks aria-hidden className="size-3.5" />
          {t('checklist-progress', { done: task.checklist.done + task.checklist.failed, total: task.checklist.total })}
        </span>
      ) : null}
    </>
  );
}
