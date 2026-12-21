// DH-02 Draft (read and comment) (/department/roster-draft, build step 5, part 3; R-17): the draft of the departments
// the person heads, read only, with their comments for the roster admins. `?week=` names a day of the week.
import { berlinDate, draftComments, isUuid, mondayOf, rosterHolidays, rosterWeek } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DepartmentTabs } from '@/components/department/department-tabs';
import { orNotFound } from '@/server/admin-page';
import { departmentTabsFor, headedUnitOf } from '@/server/department-tabs';
import { requirePage } from '@/server/pages';
import { HeadDraft } from './head-draft';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('departmenthead');
  return { title: `${t('draft')} · ELISAPART` };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string; department?: string }> }) {
  const { week, department } = await searchParams;
  const { overview, ctx } = await requirePage();
  const unitId = headedUnitOf(ctx, overview.session.activeUnitId);
  const today = berlinDate(new Date());
  // Without a week: the coming week, which is what heads comment on.
  const asked =
    week && DAY.test(week) && !Number.isNaN(Date.parse(`${week}T00:00:00Z`))
      ? week
      : mondayOf(new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10));
  const weekStart = mondayOf(asked);
  const view = unitId
    ? await orNotFound(() => rosterWeek(ctx, unitId, weekStart, { departmentId: isUuid(department) ? department : null }))
    : null;
  const comments = unitId ? await orNotFound(() => draftComments(ctx, unitId, weekStart)) : [];
  const holidays =
    unitId && view ? ((await rosterHolidays(ctx, [unitId], view.days[0] ?? weekStart, view.days.at(-1) ?? weekStart))[unitId] ?? []) : [];
  return (
    <HeadDraft
      view={view ? JSON.parse(JSON.stringify(view)) : null}
      comments={JSON.parse(JSON.stringify(comments))}
      thisWeek={mondayOf(today)}
      holidays={holidays}
      tabs={<DepartmentTabs shown={await departmentTabsFor(ctx, unitId)} current="/department/roster-draft" />}
    />
  );
}
