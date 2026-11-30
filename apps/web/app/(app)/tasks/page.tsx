// COM-09 My tasks (/tasks): the person's tasks by tab, the ones they gave others (TK-6); for those who
// manage tasks also all of the hotel.
import { listTasks, TASK_SORTS, TASK_TABS } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pagingOf, sortParam } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { pageView } from '@/server/views';
import { TasksList } from './tasks-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tasks');
  return { title: `${t('my-tasks')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const { overview, ctx } = await requirePage();
  const units = overview.units ?? [];
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  // A saved view (slice 2f, SV-4): the address, else the view the list opens with.
  const shown = await pageView(ctx, 'tasks', raw, unit?.id ?? null);
  const one = shown.one;
  const list = await orNotFound(() =>
    listTasks(ctx, {
      tab: TASK_TABS.find((tab) => tab === one('tab')) ?? 'today',
      scope: one('scope') === 'all' ? 'all' : one('scope') === 'given' ? 'given' : 'mine',
      unitId: unit?.id ?? null,
      sort: sortParam(one('sort'), TASK_SORTS),
      ...pagingOf(one),
    }),
  );
  return (
    <TasksList
      list={JSON.parse(JSON.stringify(list))}
      hotel={unit?.shortName ?? null}
      unitId={unit?.id ?? null}
      userId={overview.user.id ?? ''}
      viewId={shown.view?.id ?? null}
    />
  );
}
