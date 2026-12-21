// EMP-02 My roster (/roster, build step 5, part 2; R-2, R-19, R-20): the latest published version of a week of a
// hotel where the person reads the roster. `?week=` names a day of the week (this week without one), `?hotel=` the
// hotel when the person reads more than one.
import { berlinDate, isUuid, mondayOf, myRoster, rosterHolidays } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TimeTabs } from '@/components/time/time-tabs';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { timeTabsFor } from '@/server/time-tabs';
import { MyRoster } from './my-roster';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('roster-time')} · ELISAPART` };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string; hotel?: string }> }) {
  const { week, hotel } = await searchParams;
  const { overview, ctx } = await requirePage();
  const today = berlinDate(new Date());
  const asked = week && DAY.test(week) && !Number.isNaN(Date.parse(`${week}T00:00:00Z`)) ? week : today;
  // The hotel named, else the active one when the person reads its roster, else their first.
  const active = overview.session.activeUnitId ?? null;
  const unitId = isUuid(hotel) ? hotel : null;
  const view = await orNotFound(async () => {
    try {
      return await myRoster(ctx, { weekStart: mondayOf(asked), unitId: unitId ?? active });
    } catch (error) {
      if (unitId || !active) throw error;
      return myRoster(ctx, { weekStart: mondayOf(asked), unitId: null });
    }
  });
  const tabs = await timeTabsFor(ctx, active);
  const holidays = view.unitId
    ? ((await rosterHolidays(ctx, [view.unitId], view.days[0] ?? view.weekStart, view.days.at(-1) ?? view.weekStart))[view.unitId] ?? [])
    : [];
  return (
    <MyRoster
      view={JSON.parse(JSON.stringify(view))}
      thisWeek={mondayOf(today)}
      today={today}
      holidays={holidays}
      tabs={<TimeTabs shown={tabs} current="/roster" />}
    />
  );
}
