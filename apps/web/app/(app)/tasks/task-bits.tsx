'use client';
// What the task screens share: the status label and the "due" label of a task.
import type { TaskRow } from '@elisapart/core';
import { Clock } from 'lucide-react';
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

/** "Fällig heute", "Fällig 25.11.2026", "Überfällig seit …" or nothing for a closed task. */
export function useDueLabel() {
  const t = useTranslations('tasks');
  return (task: Pick<TaskRow, 'dueOn' | 'overdue' | 'status'>): string | null => {
    if (task.status === 'COMPLETED' || task.status === 'CANCELLED') return null;
    if (!task.dueOn) return t('no-due');
    if (task.overdue) return t('overdue-since', { date: formatDay(task.dueOn) });
    return task.dueOn === todayInBerlin() ? t('due-today') : t('due-day', { date: formatDay(task.dueOn) });
  };
}

export function DuePill({ task }: { task: Pick<TaskRow, 'dueOn' | 'overdue' | 'status'> }) {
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
