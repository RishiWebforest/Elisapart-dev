'use client';
// COM-09 My tasks. Tabs today / upcoming / overdue / in progress / for review / history, each a link
// with its own address; cards on every width. States: overdue flag, for review waiting on someone
// else, returned from review. Slice 2e: "Mine / Given by me" (TK-6), the source on each row (TK-5),
// checklist progress and the recurring mark. Department tasks come with build step 3.
import type { TaskList, TaskRow, TaskTab } from '@elisapart/core';
import { CircleCheck, History, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Pagination } from '@/components/admin/pagination';
import { SortSelect } from '@/components/admin/sort';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { setPaging } from '@/lib/paging';
import { DuePill, TaskMarks, TaskStatus, useSource } from './task-bits';
import { ViewButton } from '@/components/views/views-sheet';

const TABS: TaskTab[] = ['today', 'upcoming', 'overdue', 'in-progress', 'for-review', 'history'];

export function TasksList({
  list,
  hotel,
  userId,
  unitId = null,
  viewId = null,
}: {
  list: TaskList;
  hotel: string | null;
  userId: string;
  unitId?: string | null;
  /** The saved view shown (slice 2f, COM-19). */
  viewId?: string | null;
}) {
  const t = useTranslations('tasks');
  const tabLabel: Record<TaskTab, string> = {
    today: t('tab-today'),
    upcoming: t('upcoming'),
    overdue: t('overdue'),
    'in-progress': t('tab-in-progress'),
    'for-review': t('for-review'),
    history: t('tab-history'),
  };
  const router = useRouter();
  const source = useSource();
  // U-9: the order goes along from page to page; a tab starts in its own order (the history by last change).
  const ownOrder = (tab: TaskTab) => (tab === 'history' ? '-updated' : 'due');
  const href = (
    tab: TaskTab,
    scope = list.scope,
    page = 1,
    limit = list.pagination.limit,
    sort = tab === list.tab ? list.sort : '',
    view: string | null = viewId,
  ) => {
    const params = new URLSearchParams();
    if (view) params.set('view', view);
    if (tab !== 'today') params.set('tab', tab);
    if (scope !== 'mine') params.set('scope', scope);
    if (sort && sort !== ownOrder(tab)) params.set('sort', sort);
    const suffix = setPaging(params, page, limit).toString();
    return suffix ? `/tasks?${suffix}` : '/tasks';
  };
  const openCount = list.counts.today + list.counts.upcoming + list.counts.overdue;
  const { page, limit, total } = list.pagination;

  const meta = (task: TaskRow) => {
    if (task.status === 'FOR_REVIEW') {
      if (task.assignee.userId === userId) return t('review-pending');
      // Someone who only looks on (a manager on "All in the hotel") is told whose review it waits for.
      return task.reviewer && task.reviewer.userId !== userId
        ? t('waiting-for-review-by', { name: task.reviewer.displayName })
        : t('waiting-for-your-review');
    }
    return list.scope !== 'mine' || task.assignee.userId !== userId ? task.assignee.displayName : task.createdBy.displayName;
  };

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader
        title={list.scope === 'all' ? t('all-tasks') : list.scope === 'given' ? t('given-tasks') : t('my-tasks')}
        subtitle={t('subtitle', { hotel: hotel ?? t('all-hotels'), open: openCount, overdue: list.counts.overdue })}
        actions={
          <>
            {list.may.create || list.may.seeAll || list.scope !== 'mine' ? (
              <div
                role="group"
                aria-label={t('scope-label')}
                className="flex rounded-sm border border-border-control bg-surface p-0.5 text-sm"
              >
                {(list.may.seeAll ? (['mine', 'given', 'all'] as const) : (['mine', 'given'] as const)).map((scope) => (
                  <Link
                    key={scope}
                    href={href(list.tab, scope)}
                    aria-current={list.scope === scope ? 'true' : undefined}
                    className={cn(
                      'rounded-sm px-3 py-1.5',
                      list.scope === scope ? 'bg-secondary text-fg-on-brand' : 'text-fg-muted hover:text-fg',
                    )}
                  >
                    {t(scope === 'mine' ? 'scope-mine' : scope === 'given' ? 'scope-given' : 'scope-all')}
                  </Link>
                ))}
              </div>
            ) : null}
            {list.may.create ? (
              <Link href="/tasks/new" className={buttonVariants()}>
                <Plus aria-hidden />
                {t('new-task')}
              </Link>
            ) : null}
          </>
        }
      />

      <ListToolbar>
        <div className="mb-3 flex justify-end">
          <ViewButton
            listKey="tasks"
            unitId={unitId}
            current={{
              filters: { ...(list.tab !== 'today' ? { tab: list.tab } : {}), ...(list.scope !== 'mine' ? { scope: list.scope } : {}) },
              sort: list.sort || null,
              limit: list.pagination.limit,
              columns: null,
            }}
            currentViewId={viewId}
            columns={[]}
            sorts={[
              { name: 'due', label: t('sort-due') },
              { name: 'title', label: t('title') },
              { name: 'created', label: t('sort-created') },
              { name: 'updated', label: t('sort-updated') },
            ]}
            hrefFor={(settings, view) =>
              href(
                (TABS.find((tab) => tab === settings.filters.tab) ?? 'today') as TaskTab,
                (['mine', 'given', 'all'].find((scope) => scope === settings.filters.scope) ?? 'mine') as TaskList['scope'],
                1,
                settings.limit ?? 25,
                settings.sort ?? '',
                view,
              )
            }
          />
        </div>
        <nav aria-label={t('my-tasks')} className="overflow-x-auto border-b border-border">
          <ul className="flex gap-1">
            {TABS.map((tab) => (
              <li key={tab}>
                <Link
                  href={href(tab)}
                  aria-current={tab === list.tab ? 'page' : undefined}
                  className={cn(
                    'inline-flex h-11 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 text-sm text-fg-muted hover:text-fg',
                    tab === list.tab && 'border-secondary font-medium text-fg-brand',
                  )}
                >
                  {tabLabel[tab]}
                  {tab !== 'history' && list.counts[tab] > 0 ? (
                    <span
                      className={cn(
                        'rounded-full px-1.5 text-xs',
                        tab === 'overdue' ? 'bg-status-danger-bg text-status-danger-fg' : 'bg-muted text-fg-muted',
                      )}
                    >
                      {list.counts[tab]}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {list.items.length > 1 ? (
          <SortSelect
            className="mt-3 justify-end"
            sort={list.sort}
            columns={[
              { name: 'due', label: t('sort-due') },
              { name: 'title', label: t('title') },
              { name: 'created', label: t('sort-created') },
              { name: 'updated', label: t('sort-updated') },
            ]}
            onChange={(sort) => router.push(href(list.tab, list.scope, 1, limit, sort))}
          />
        ) : null}
      </ListToolbar>

      {list.items.length === 0 ? (
        list.tab === 'history' ? (
          <ListEmpty on="page" icon={History} title={t('empty-history')} />
        ) : (
          <ListEmpty on="page" icon={CircleCheck} title={t('empty')} />
        )
      ) : null}
      <ul className="flex flex-col gap-2 empty:hidden">
        {list.items.map((task) => (
          <li key={task.id}>
            <Link
              href={`/tasks/${task.id}`}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-surface px-4 py-3 hover:border-border-control"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="line-clamp-2 font-medium">{task.title}</p>
                <p className="truncate text-xs text-fg-muted">
                  {task.number} · {meta(task)}
                  {hotel ? '' : ` · ${task.unitShortName}`}
                </p>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                  <span>{source(task)}</span>
                  <TaskMarks task={task} />
                </p>
              </div>
              {list.tab === 'history' || task.status === 'FOR_REVIEW' || task.returned ? <TaskStatus task={task} /> : null}
              <DuePill task={task} />
            </Link>
          </li>
        ))}
      </ul>
      <Pagination on="page" page={page} limit={limit} total={total} hrefFor={(p, l) => href(list.tab, list.scope, p, l)} />
    </div>
  );
}
