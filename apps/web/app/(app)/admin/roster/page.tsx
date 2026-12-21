// ADM-02 Roster editor (/admin/roster, build step 5, part 1; rules R-2 to R-7): one week of the active hotel,
// people by department and the seven days, with the draft shifts. `?week=` names a day of the week to show
// (this week without one), `?department=` narrows it to one department.
import { berlinDate, isUuid, mondayOf, rosterHolidays, rosterWeek } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { RosterPage } from './roster-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('roster-admin')} · ELISAPART` };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string; department?: string }> }) {
  const { week, department } = await searchParams;
  const { overview, ctx } = await requirePage();
  const units = (overview.units ?? []).filter((unit) => unit.type === 'HOTEL');
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const today = berlinDate(new Date());
  const asked = week && DAY.test(week) && !Number.isNaN(Date.parse(`${week}T00:00:00Z`)) ? week : today;
  const weekStart = mondayOf(asked);
  const departmentId = isUuid(department) ? department : null;
  const view = unit ? await orNotFound(() => rosterWeek(ctx, unit.id, weekStart, { departmentId })) : null;
  const holidays =
    unit && view ? ((await rosterHolidays(ctx, [unit.id], view.days[0] ?? weekStart, view.days.at(-1) ?? weekStart))[unit.id] ?? []) : [];
  return (
    <RosterPage
      hotel={unit ? { id: unit.id, shortName: unit.shortName } : null}
      thisWeek={mondayOf(today)}
      today={today}
      departmentId={departmentId}
      view={view ? JSON.parse(JSON.stringify(view)) : null}
      holidays={holidays}
    />
  );
}
